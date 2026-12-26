import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryBackend } from "./helpers/memory-backend.js";
import { readFileTool } from "../src/tools/builtin/read-file.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { editFileTool } from "../src/tools/builtin/edit-file.js";
import { readDirTool } from "../src/tools/builtin/read-dir.js";
import { searchFilesTool } from "../src/tools/builtin/search-files.js";
import { readCsvTool } from "../src/tools/builtin/read-csv.js";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import { querySqliteTool } from "../src/tools/builtin/query-sqlite.js";
import { makeRunSkillScriptTool } from "../src/skill/run-script.js";
import { loadSkill } from "../src/skill/load.js";
import { buildRuntime } from "../src/host/runtime.js";
import { LocalBackend, SandboxBackend } from "../src/execution/index.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MockAdapter } from "../src/model/mock.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { evalChildArgv } from "../src/cli/eval.js";

const dirs: string[] = [];
function makeDir(prefix = "auriga-tool-backend-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("builtin file tools use the injected backend (AU-91)", () => {
  it("read_file reads virtual backend content instead of host files", async () => {
    const cwd = makeDir();
    writeFileSync(join(cwd, "a.txt"), "host-content");
    const backend = new MemoryBackend({ workspaceRoot: cwd, files: { "a.txt": "virtual-content" } });
    const result = await readFileTool.execute({ path: "a.txt" }, { cwd, backend });
    expect(result).toMatchObject({ ok: true, output: "virtual-content", truncated: false });
    expect(backend.readCalls).toContain(join(cwd, "a.txt"));
  });

  it("write_file and edit_file mutate virtual backend content and never touch host files", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({ workspaceRoot: cwd });
    const write = await writeFileTool.execute({ path: "nested/new.txt", content: "one\ntwo\n" }, { cwd, backend });
    expect(write.ok).toBe(true);
    expect(write.output).toContain("wrote 8 bytes");
    expect(existsSync(join(cwd, "nested", "new.txt"))).toBe(false);
    expect(backend.writeCalls).toHaveLength(1);

    backend.files.set(join(cwd, "edit.txt"), "alpha\nbeta\n");
    const edit = await editFileTool.execute(
      { path: "edit.txt", old_string: "beta", new_string: "gamma" },
      { cwd, backend },
    );
    expect(edit.ok).toBe(true);
    expect(backend.files.get(join(cwd, "edit.txt"))).toBe("alpha\ngamma\n");
    expect(backend.readCalls).toContain(join(cwd, "edit.txt"));
  });

  it("read_dir and search_files walk the backend directory tree", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      files: {
        "a.txt": "one",
        "src/b.ts": "const needle = 1;\nconst other = 2;\n",
        "src/c.bin": Buffer.from([0, 1, 2, 3]),
      },
    });
    const dir = await readDirTool.execute({}, { cwd, backend });
    expect(dir.ok).toBe(true);
    expect(dir.output).toBe("a.txt\nsrc");
    expect(backend.readDirCalls).toContain(cwd);

    const search = await searchFilesTool.execute({ pattern: "needle" }, { cwd, backend });
    expect(search.ok).toBe(true);
    expect(search.output).toBe("src/b.ts:1: const needle = 1;");
    expect(backend.readDirCalls).toContain(join(cwd, "src"));
    expect(backend.readCalls).toContain(join(cwd, "src", "b.ts"));
  });

  it("read_csv uses backend stat/read", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({ workspaceRoot: cwd, files: { "data.csv": "name,age\nalice,30\n" } });
    const result = await readCsvTool.execute({ path: "data.csv" }, { cwd, backend });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("alice");
    expect(backend.readCalls).toContain(join(cwd, "data.csv"));
  });

  it("refuses query_sqlite on a backend without local files", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      capabilities: {
        kind: "ssh",
        local: false,
        localFiles: false,
        environment: "minimal",
        inheritsHostEnvironment: false,
        network: "denied",
      },
    });
    const result = await querySqliteTool.execute({ path: "db.sqlite", sql: "select 1" }, { cwd, backend });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("requires a local backend");
    expect(backend.readCalls).toEqual([]);
  });
});

describe("run_shell and run_skill_script use the injected backend", () => {
  it("run_shell forwards command, timeout and cwd to backend.exec and maps the result", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      exec: () => ({
        id: "x",
        backend: "memory",
        ok: false,
        stdout: "captured",
        stderr: "err",
        output: "captured\n[stderr]\nerr",
        truncated: true,
        exitCode: 2,
        timedOut: false,
        aborted: false,
        cancelled: false,
        error: "exit code 2",
        durationMs: 1,
      }),
    });
    const result = await runShellTool.execute({ command: "echo host-must-not-run", timeoutMs: 1234 }, { cwd, backend });
    expect(result).toEqual({
      ok: false,
      output: "captured\n[stderr]\nerr",
      truncated: true,
      error: "exit code 2",
    });
    expect(backend.execCalls).toHaveLength(1);
    expect(backend.execCalls[0]).toMatchObject({
      command: "echo host-must-not-run",
      cwd,
      timeoutMs: 1234,
      label: "command",
    });
  });

  it("run_shell fails closed when the backend cannot execute", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      capabilities: { exec: false, available: false, unavailableReason: "backend is offline" },
    });
    const result = await runShellTool.execute({ command: "echo hi" }, { cwd, backend });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("backend is offline");
    expect(backend.execCalls).toHaveLength(0);
  });

  it("run_skill_script sends direct argv to backend.exec without spawning locally", async () => {
    const cwd = makeDir();
    const skillDir = join(cwd, "demo");
    mkdirSync(join(skillDir, "scripts"), { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: d\npermissions: shell\n---\n# Skill\n");
    const script = join(skillDir, "scripts", "echo.sh");
    writeFileSync(script, "#!/bin/sh\necho host-must-not-run\n");
    chmodSync(script, 0o755);
    const skill = await loadSkill(skillDir);
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      exec: () => ({
        id: "s",
        backend: "memory",
        ok: true,
        stdout: "script-output",
        stderr: "",
        output: "script-output",
        truncated: false,
        exitCode: 0,
        timedOut: false,
        aborted: false,
        cancelled: false,
        durationMs: 0,
      }),
    });
    const tool = makeRunSkillScriptTool([skill]);
    const result = await tool.execute({ skill: "demo", script: "echo.sh", args: ["one", "two"] }, { cwd, backend });
    expect(result).toMatchObject({ ok: true, output: "script-output", truncated: false });
    expect(backend.execCalls).toHaveLength(1);
    expect(backend.execCalls[0]).toMatchObject({
      command: realpathSync(script),
      args: ["one", "two"],
      cwd,
      label: "script",
    });
  });

  it("run_skill_script refuses non-local backends instead of reading host skill files", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      capabilities: { kind: "ssh", local: false, localFiles: false, environment: "minimal", inheritsHostEnvironment: false },
    });
    const tool = makeRunSkillScriptTool([
      { name: "demo", description: "d", dir: cwd, body: "body", permissions: ["shell"] },
    ]);
    const result = await tool.execute({ skill: "demo", script: "echo.sh" }, { cwd, backend });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("requires a local-files backend");
    expect(backend.execCalls).toHaveLength(0);
  });
});

describe("runtime and loop backend wiring", () => {
  it("buildRuntime selects local or sandbox backend and exposes it on config", () => {
    const cwd = makeDir();
    const local = buildRuntime({
      cwd,
      maxTurns: 5,
      maxOutputTokens: 1000,
      dangerLevel: 0,
      model: new MockAdapter([]),
    });
    expect(local.backend).toBeInstanceOf(LocalBackend);
    const sandbox = buildRuntime({
      cwd,
      maxTurns: 5,
      maxOutputTokens: 1000,
      dangerLevel: 0,
      model: new MockAdapter([]),
      backend: "sandbox",
    });
    expect(sandbox.backend).toBeInstanceOf(SandboxBackend);
    expect(sandbox.config.sandbox).toEqual({ mode: "workspace", allowNetwork: false });
    expect(local.config.sandbox).toBeUndefined();
  });

  it("passes config.backend to tools and to the verify command through backend.exec", async () => {
    const cwd = makeDir();
    const backend = new MemoryBackend({
      workspaceRoot: cwd,
      exec: () => ({
        id: "verify",
        backend: "memory",
        ok: true,
        stdout: "verified-via-backend",
        stderr: "",
        output: "verified-via-backend",
        truncated: false,
        exitCode: 0,
        timedOut: false,
        aborted: false,
        cancelled: false,
        durationMs: 0,
      }),
    });
    const registry = new MapToolRegistry();
    registry.register(writeFileTool);
    const log = new InMemoryEventLog();
    const termination = await runAgentLoop("write x.txt", {
      assembler: new FullReplayAssembler(),
      model: new MockAdapter([
        { role: "assistant", content: "writing", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "x.txt", content: "hi\n" } }] },
        { role: "assistant", content: "done" },
      ]),
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      backend,
      config: { cwd, maxTurns: 5, maxOutputTokens: 8000 },
      verifyCommand: "fake-verify",
      log,
    });
    expect(termination.reason).toBe("completed");
    expect(backend.writeCalls).toHaveLength(1);
    expect(backend.execCalls).toHaveLength(1);
    expect(backend.execCalls[0]).toMatchObject({ command: "fake-verify", cwd, timeoutMs: 30_000 });
    const verify = log.events.filter((e) => e.type === "verify");
    expect(verify).toHaveLength(1);
    expect(verify[0]).toMatchObject({ command: "fake-verify", exitCode: 0 });
    expect(verify[0]!.stdout).toContain("verified-via-backend");
    expect(existsSync(join(cwd, "x.txt"))).toBe(false);
  });

  it("evalChildArgv forwards backend and sandbox network flags", () => {
    const base = { cliEntry: "/app/cli.js", logDir: "/logs", maxTurns: 5, dangerLevel: 3 };
    const plain = evalChildArgv(base, "go", "/ws", "/logs/x.jsonl");
    expect(plain).not.toContain("--backend");
    expect(plain).not.toContain("--sandbox-network");
    expect(plain).not.toContain("--sandbox-loopback");
    expect(plain).not.toContain("--sandbox-read-isolation");
    const sandbox = evalChildArgv(
      { ...base, backend: "sandbox", sandboxNetwork: true, sandboxLoopback: true, sandboxReadIsolation: true },
      "go",
      "/ws",
      "/logs/x.jsonl",
    );
    expect(sandbox[sandbox.indexOf("--backend") + 1]).toBe("sandbox");
    expect(sandbox).toContain("--sandbox-network");
    expect(sandbox).toContain("--sandbox-loopback");
    expect(sandbox).toContain("--sandbox-read-isolation");
  });
});
