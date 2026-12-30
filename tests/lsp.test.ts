import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLspConfig, loadLspServers, selectLspServer, TYPESCRIPT_LSP_SERVER, type LspServerSpec } from "../src/lsp/config.js";
import { LspDiagnosticsService, toDiagnosticItems } from "../src/lsp/diagnostics.js";
import { effectiveLsp, parseArgs } from "../src/cli/args.js";
import { evalChildArgv, evalRunSettings } from "../src/cli/eval.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { editFileTool } from "../src/tools/builtin/edit-file.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import type { Message, Tool } from "../src/types.js";
import type { ModelAdapter } from "../src/model/adapter.js";

const FAKE_SERVER = fileURLToPath(new URL("./fixtures/lsp-fake-server.mjs", import.meta.url));

const dirs: string[] = [];
const services: LspDiagnosticsService[] = [];
function tempDir(prefix = "auriga-lsp-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
function fakeSpec(mode = "normal", overrides: Partial<LspServerSpec> = {}): LspServerSpec {
  return {
    name: "fake",
    command: process.execPath,
    args: [FAKE_SERVER, mode],
    extensions: [".ts"],
    languageIds: { ".ts": "typescript" },
    timeoutMs: 1500,
    diagnosticsTimeoutMs: 1500,
    ...overrides,
  };
}
function makeService(cwd: string, spec: LspServerSpec, maxDiagnostics?: number): LspDiagnosticsService {
  const service = new LspDiagnosticsService({
    cwd,
    servers: [spec],
    ...(maxDiagnostics !== undefined ? { maxDiagnostics } : {}),
  });
  services.push(service);
  return service;
}
afterEach(async () => {
  for (const service of services.splice(0)) {
    await service.close().catch(() => undefined);
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("LSP config", () => {
  it("parses extra language servers and keeps TypeScript as the built-in fallback", () => {
    const dir = tempDir();
    const config = join(dir, "lsp.json");
    writeFileSync(
      config,
      JSON.stringify({
        servers: [
          {
            name: "python",
            command: "pyright-langserver",
            args: ["--stdio"],
            extensions: [".PY"],
            languageIds: { ".PY": "python" },
            timeoutMs: 2000,
            diagnosticsTimeoutMs: 1000,
          },
        ],
      }),
      "utf8",
    );
    const servers = loadLspServers(config);
    expect(servers.map((s) => s.name)).toEqual(["python", TYPESCRIPT_LSP_SERVER.name]);
    expect(selectLspServer(servers, ".py")?.languageIds?.[".py"]).toBe("python");
    expect(selectLspServer(servers, ".TSX")?.name).toBe("typescript");
    expect(selectLspServer(servers, ".go")).toBeUndefined();
  });

  it("rejects malformed config entries", () => {
    expect(() => parseLspConfig({})).toThrow(/servers/);
    expect(() => parseLspConfig({ servers: [{ name: "x", command: "y", extensions: ["py"] }] })).toThrow(/extensions/);
    expect(() => parseLspConfig({ servers: [{ name: "x", command: "y", extensions: [".py"], timeoutMs: 0 }] })).toThrow(/timeoutMs/);
    expect(() => parseLspConfig({ servers: [{ name: "", command: "y", extensions: [".py"] }] })).toThrow(/name/);
  });
});

describe("toDiagnosticItems", () => {
  it("converts 0-based LSP ranges to 1-based lines/columns and maps severities", () => {
    const items = toDiagnosticItems([
      { range: { start: { line: 2, character: 4 } }, severity: 1, source: "ts", message: "bad type" },
      { range: { start: { line: 0, character: 0 } }, severity: 2, message: "warn" },
      { message: "no range" },
      { message: "   " },
    ]);
    expect(items).toEqual([
      { line: 3, column: 5, severity: "error", message: "bad type", source: "ts" },
      { line: 1, column: 1, severity: "warning", message: "warn" },
      { line: 1, column: 1, severity: "error", message: "no range" },
    ]);
  });
});

describe("LspDiagnosticsService", () => {
  it("publishes diagnostics on didOpen and didChange, and caps the displayed items", async () => {
    const ws = tempDir();
    mkdirSync(join(ws, "src"), { recursive: true });
    const file = join(ws, "src", "a.ts");
    writeFileSync(file, 'const x: number = "bad"; // ERROR_LINE\n// WARN_LINE\n', "utf8");
    const service = makeService(ws, fakeSpec(), 1);

    const first = await service.diagnose("src/a.ts");
    expect(first).toBeDefined();
    expect(first!.server).toBe("fake");
    expect(first!.total).toBe(2);
    expect(first!.diagnostics).toHaveLength(1);
    expect(first!.diagnostics[0]).toMatchObject({
      line: 1,
      column: 1,
      severity: "error",
      source: "fake-lsp",
      message: "Type 'string' is not assignable to type 'number'.",
    });

    // Same file, clean after edit: didChange path, zero diagnostics.
    writeFileSync(file, "const x: number = 1;\n", "utf8");
    const second = await service.diagnose("src/a.ts");
    expect(second).toMatchObject({ server: "fake", total: 0, diagnostics: [] });

    // Warning-only content comes back through the same open document.
    writeFileSync(file, "const y = 1; // WARN_LINE\n", "utf8");
    const third = await service.diagnose("src/a.ts");
    expect(third!.diagnostics).toEqual([
      { line: 1, column: 5, severity: "warning", message: "unused variable", source: "fake-lsp" },
    ]);
  });

  it("refuses paths outside the workspace, including symlink escapes", async () => {
    const ws = tempDir();
    const outside = tempDir("auriga-lsp-outside-");
    writeFileSync(join(outside, "outside.ts"), "// ERROR_LINE\n", "utf8");
    symlinkSync(join(outside, "outside.ts"), join(ws, "link.ts"));
    const service = makeService(ws, fakeSpec());
    expect(await service.diagnose("../outside.ts")).toBeUndefined();
    expect(await service.diagnose("link.ts")).toBeUndefined();
    // Unsupported extension: skip without starting a server.
    writeFileSync(join(ws, "readme.md"), "# hi\n", "utf8");
    expect(await service.diagnose("readme.md")).toBeUndefined();
  });

  it("skips a missing server without throwing", async () => {
    const ws = tempDir();
    writeFileSync(join(ws, "a.ts"), "// ERROR_LINE\n", "utf8");
    const service = makeService(ws, fakeSpec("normal", { command: "auriga-lsp-definitely-missing-binary" }));
    expect(await service.diagnose("a.ts")).toBeUndefined();
    expect(await service.diagnose("a.ts")).toBeUndefined();
  });

  it("turns init timeout into an error result once, then skips that server", async () => {
    const ws = tempDir();
    writeFileSync(join(ws, "a.ts"), "// ERROR_LINE\n", "utf8");
    const service = makeService(ws, fakeSpec("hang-init", { timeoutMs: 120 }));
    const first = await service.diagnose("a.ts");
    expect(first?.error).toContain("timed out");
    expect(await service.diagnose("a.ts")).toBeUndefined();
  });

  it("times out waiting for publishDiagnostics without blocking the edit", async () => {
    const ws = tempDir();
    writeFileSync(join(ws, "a.ts"), "// ERROR_LINE\n", "utf8");
    const service = makeService(ws, fakeSpec("hang-diag", { diagnosticsTimeoutMs: 120 }));
    const result = await service.diagnose("a.ts");
    expect(result).toMatchObject({ path: "a.ts", server: "fake", total: 0, timedOut: true });
    expect(result?.diagnostics).toEqual([]);
  });

  it("reports a crash mid-request as an error result, not an exception", async () => {
    const ws = tempDir();
    writeFileSync(join(ws, "a.ts"), "// ERROR_LINE\n", "utf8");
    const service = makeService(ws, fakeSpec("crash-edit"));
    const result = await service.diagnose("a.ts");
    expect(result?.error).toMatch(/exited/);
  });

  it("answers server→client workspace/configuration requests so the server never hangs", async () => {
    const ws = tempDir();
    writeFileSync(join(ws, "a.ts"), "// ERROR_LINE\n", "utf8");
    const log = join(ws, "server-request.log");
    process.env.LSP_FAKE_LOG = log;
    try {
      const service = makeService(ws, fakeSpec("ping-client"));
      const result = await service.diagnose("a.ts");
      expect(result?.diagnostics.length).toBe(1);
      // The fake server creates the file before writing the JSON line; wait
      // for a complete parseable line instead of racing existsSync + readFileSync.
      let entry: { id: number; result: unknown } | undefined;
      for (let i = 0; i < 100 && entry === undefined; i++) {
        if (existsSync(log)) {
          const raw = readFileSync(log, "utf8").trim();
          if (raw !== "") {
            try {
              entry = JSON.parse(raw.split("\n")[0]!) as { id: number; result: unknown };
            } catch {
              // Partially written line; retry until the deadline.
            }
          }
        }
        if (entry === undefined) await new Promise((r) => setTimeout(r, 10));
      }
      expect(entry).toEqual({ id: 9001, result: [null] });
    } finally {
      delete process.env.LSP_FAKE_LOG;
    }
  });

  it("kills a server that ignores shutdown/exit and removes it", async () => {
    const ws = tempDir();
    const pidFile = join(ws, "pid.txt");
    writeFileSync(join(ws, "a.ts"), "// ERROR_LINE\n", "utf8");
    process.env.LSP_FAKE_PID_FILE = pidFile;
    try {
      const service = makeService(ws, fakeSpec("ignore-exit"));
      const result = await service.diagnose("a.ts");
      expect(result?.diagnostics.length).toBe(1);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await service.close();
      let alive = true;
      for (let i = 0; i < 30 && alive; i++) {
        try {
          process.kill(pid, 0);
          await new Promise((r) => setTimeout(r, 20));
        } catch {
          alive = false;
        }
      }
      expect(alive).toBe(false);
    } finally {
      delete process.env.LSP_FAKE_PID_FILE;
    }
  });
});

class RecordingModel implements ModelAdapter {
  calls: Message[][] = [];
  private index = 0;
  constructor(private responses: Message[]) {}
  async generate(messages: Message[], _tools: Tool[]): Promise<Message> {
    this.calls.push(messages.map((m) => ({ ...m })));
    return this.responses[this.index++] ?? { role: "assistant", content: "done" };
  }
}

describe("loop integration", () => {
  function makeLoop(cwd: string, diagnostics: LspDiagnosticsService, model: ModelAdapter) {
    const registry = new MapToolRegistry();
    registry.register(writeFileTool);
    registry.register(editFileTool);
    const log = new InMemoryEventLog();
    const deps = {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd, maxTurns: 10, maxOutputTokens: 8000 },
      log,
      diagnostics,
    };
    return { log, deps };
  }

  it("makes a type error visible before the next model request and updates after edit_file", async () => {
    const ws = tempDir();
    const service = makeService(ws, fakeSpec());
    const model = new RecordingModel([
      {
        role: "assistant",
        content: "write",
        toolCalls: [{ id: "1", name: "write_file", arguments: { path: "a.ts", content: "// ERROR_LINE\n" } }],
      },
      {
        role: "assistant",
        content: "edit",
        toolCalls: [
          { id: "2", name: "edit_file", arguments: { path: "a.ts", old_string: "ERROR_LINE", new_string: "WARN_LINE" } },
        ],
      },
      { role: "assistant", content: "done" },
    ]);
    const { log, deps } = makeLoop(ws, service, model);
    const term = await runAgentLoop("fix the type error", deps);
    expect(term.reason).toBe("completed");

    const events = log.events.filter((e) => e.type === "diagnostics");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ path: "a.ts", server: "fake", total: 1 });
    expect(events[1]).toMatchObject({ path: "a.ts", server: "fake", total: 1 });
    if (events[1]!.type === "diagnostics") expect(events[1]!.diagnostics[0]!.severity).toBe("warning");

    // The second model call already sees the error diagnostic as a system message.
    const secondRequest = model.calls[1]!;
    const diagnosticMsg = secondRequest.find((m) => m.role === "system" && m.content.includes("[diagnostics]"));
    expect(diagnosticMsg).toBeDefined();
    expect(diagnosticMsg!.content).toContain("[diagnostics] a.ts (fake): 1 error(s), 0 warning(s)");
    expect(diagnosticMsg!.content).toContain("1:1 error Type 'string' is not assignable to type 'number'.");
    // The third call carries the newest diagnostics (warning), while the earlier
    // error message stays in history as the record of what was fixed.
    const thirdMsgs = model.calls[2]!.filter((m) => m.role === "system" && m.content.includes("[diagnostics] a.ts"));
    expect(thirdMsgs).toHaveLength(2);
    expect(thirdMsgs.at(-1)!.content).toContain("1 warning(s)");
    expect(thirdMsgs.at(-1)!.content).toContain("unused variable");
  });

  it("completes the edit and the loop even when LSP hangs or crashes", async () => {
    for (const mode of ["hang-diag", "crash-edit"] as const) {
      const ws = tempDir();
      const service = makeService(ws, fakeSpec(mode, { diagnosticsTimeoutMs: 100 }));
      const model = new RecordingModel([
        {
          role: "assistant",
          content: "write",
          toolCalls: [{ id: "1", name: "write_file", arguments: { path: "a.ts", content: "// ERROR_LINE\n" } }],
        },
        { role: "assistant", content: "done anyway" },
      ]);
      const { log, deps } = makeLoop(ws, service, model);
      const term = await runAgentLoop("write it", deps);
      expect(term.reason).toBe("completed");
      expect(readFileSync(join(ws, "a.ts"), "utf8")).toBe("// ERROR_LINE\n");
      expect(log.events.some((e) => e.type === "tool_settled" && e.result.ok)).toBe(true);
      const diag = log.events.find((e) => e.type === "diagnostics");
      expect(diag).toBeDefined();
      expect(model.calls.length).toBe(2);
    }
  });
});

describe("CLI and eval wiring", () => {
  it("defaults LSP diagnostics on and supports --no-lsp", () => {
    expect(parseArgs(["goal"]).lsp).toBeUndefined();
    expect(effectiveLsp(parseArgs(["goal"]))).toBe(true);
    expect(parseArgs(["--lsp", "goal"]).lsp).toBe(true);
    expect(parseArgs(["--no-lsp", "goal"]).noLsp).toBe(true);
    expect(effectiveLsp(parseArgs(["--no-lsp", "goal"]))).toBe(false);
    expect(parseArgs(["--lsp", "--no-lsp", "goal"]).usageError).toContain("conflict");
    const args = parseArgs(["--lsp-config", "/tmp/lsp.json", "goal"]);
    expect(args.lsp).toBe(true);
    expect(args.lspConfig).toBe("/tmp/lsp.json");
    expect(parseArgs(["--lsp-config"]).usageError).toContain("--lsp-config requires a value");
  });

  it("forwards --lsp flags to eval children and records them in settings", () => {
    const base = { cliEntry: "/repo/dist/cli.js", logDir: "/logs", maxTurns: 40, dangerLevel: 3 };
    const explicit = evalChildArgv({ ...base, lsp: { config: "/tmp/lsp.json" } }, "go", "/ws", "/logs/x.jsonl");
    expect(explicit.indexOf("--lsp")).toBeGreaterThan(-1);
    expect(explicit[explicit.indexOf("--lsp-config") + 1]).toBe("/tmp/lsp.json");
    expect(explicit.indexOf("--")).toBeLessThan(explicit.indexOf("go"));
    const plain = evalChildArgv(base, "go", "/ws", "/logs/x.jsonl");
    expect(plain).toContain("--no-lsp");
    expect(plain).not.toContain("--lsp");
    const settings = evalRunSettings({ ...base, lsp: {} }, {});
    expect(settings.lsp).toEqual({});
  });
});