import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acpSelfCheck, formatDoctorReport, runDoctor } from "../src/cli/doctor.js";
import { cliEntry, isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-doctor-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const HUB_ENV = { MODEL_HUB_URL: "http://127.0.0.1:8791", MODEL_HUB_TOKEN: "sekret-token" };

describe("runDoctor", () => {
  it("passes every check and exits 0 when a model is configured", () => {
    const home = tempDir();
    const report = runDoctor({
      env: HUB_ENV,
      home,
      nodeVersion: "22.23.1",
      engines: ">=22.0.0",
      platform: "linux",
      bwrapPath: process.execPath,
      lspServerPath: null,
    });
    expect(report.exitCode).toBe(0);
    expect(report.checks.map((c) => c.status)).toEqual(["ok", "ok", "ok", "ok", "warn", "ok", "ok"]);
  });

  it("fails when Node is below the engines lower bound", () => {
    const home = tempDir();
    const report = runDoctor({ env: HUB_ENV, home, nodeVersion: "20.20.2", engines: ">=22.0.0" });
    expect(report.exitCode).toBe(1);
    expect(report.checks[0]?.status).toBe("fail");
    expect(report.checks[0]?.detail).toContain("below >=22.0.0");
  });

  it("fails when no model is configured", () => {
    const home = tempDir();
    const report = runDoctor({ env: {}, home, nodeVersion: "22.23.1", engines: ">=22.0.0" });
    expect(report.exitCode).toBe(1);
    expect(report.checks.find((c) => c.label === "model config")?.status).toBe("fail");
  });

  it("fails when --model-config points at a file that does not exist", () => {
    const home = tempDir();
    const missing = join(home, "nope.json");
    const report = runDoctor({ env: {}, home, modelConfig: missing, nodeVersion: "22.23.1", engines: ">=22.0.0" });
    expect(report.exitCode).toBe(1);
    expect(report.checks.find((c) => c.label === "model config")?.detail).toContain("not found");
  });

  it("never prints a token", () => {
    const home = tempDir();
    const report = runDoctor({ env: HUB_ENV, home, nodeVersion: "22.23.1", engines: ">=22.0.0" });
    const text = formatDoctorReport(report);
    expect(text).toContain("http://127.0.0.1:8791");
    expect(text).toContain("env MODEL_HUB_URL");
    expect(text).not.toContain("sekret-token");
  });

  it("creates the session directory", () => {
    const home = tempDir();
    const report = runDoctor({ env: HUB_ENV, home, nodeVersion: "22.23.1", engines: ">=22.0.0" });
    const dir = join(home, ".auriga", "sessions");
    expect(existsSync(dir)).toBe(true);
    expect(report.checks.find((c) => c.label === "session dir")?.status).toBe("ok");
  });

  it("reports the config file as the source when env is empty", () => {
    const home = tempDir();
    const report = runDoctor({ env: {}, home, nodeVersion: "22.23.1", engines: ">=22.0.0" });
    expect(report.checks.find((c) => c.label === "model config")?.detail).toContain(join(home, ".auriga", "model.json"));
  });

  it("reports the sandbox backend and warns when the wrapper is absent", () => {
    const home = tempDir();
    const present = runDoctor({
      env: HUB_ENV,
      home,
      nodeVersion: "22.23.1",
      engines: ">=22.0.0",
      platform: "linux",
      bwrapPath: process.execPath,
    });
    const presentCheck = present.checks.find((c) => c.label === "sandbox");
    expect(presentCheck?.status).toBe("ok");
    expect(presentCheck?.detail).toContain("bubblewrap");
    expect(presentCheck?.detail).toContain("read isolation supported");

    const missing = runDoctor({
      env: HUB_ENV,
      home,
      nodeVersion: "22.23.1",
      engines: ">=22.0.0",
      platform: "linux",
      bwrapPath: "/nonexistent/bwrap",
    });
    const missingCheck = missing.checks.find((c) => c.label === "sandbox");
    expect(missingCheck?.status).toBe("warn");
    expect(missingCheck?.detail).toContain("bubblewrap");
    expect(missing.exitCode).toBe(0);
  });
});

describe("lsp check", () => {
  it("reports a found Typescript language server and warns when it is missing", () => {
    const home = tempDir();
    const fake = join(home, "typescript-language-server");
    writeFileSync(fake, "#!/bin/sh\n");
    chmodSync(fake, 0o755);
    const base = { env: HUB_ENV, home, nodeVersion: "22.23.1", engines: ">=22.0.0" };
    const present = runDoctor({ ...base, lspServerPath: fake });
    const presentCheck = present.checks.find((c) => c.label === "lsp");
    expect(presentCheck?.status).toBe("ok");
    expect(presentCheck?.detail).toContain("typescript-language-server");
    expect(presentCheck?.detail).toContain("--no-lsp");
    const missing = runDoctor({ ...base, lspServerPath: null });
    const missingCheck = missing.checks.find((c) => c.label === "lsp");
    expect(missingCheck?.status).toBe("warn");
    expect(missingCheck?.detail).toContain("silently skips diagnostics");
    expect(missing.exitCode).toBe(0);
  });
});

describe("lsp config check", () => {
  it("validates --lsp-config, reports custom server availability without args, and fails on invalid JSON", () => {
    const home = tempDir();
    const base = { env: HUB_ENV, home, nodeVersion: "22.23.1", engines: ">=22.0.0", lspServerPath: null };
    const good = join(home, "lsp.json");
    writeFileSync(
      good,
      JSON.stringify({
        servers: [
          { name: "py", command: process.execPath, args: ["--secret-lsp-arg"], extensions: [".py"] },
        ],
      }),
    );
    const goodReport = runDoctor({ ...base, lspConfig: good });
    const goodCheck = goodReport.checks.find((c) => c.label === "lsp");
    expect(goodCheck?.status).toBe("ok");
    expect(goodCheck?.detail).toContain("1 custom server(s)");
    expect(goodCheck?.detail).toContain("py (available)");
    expect(formatDoctorReport(goodReport)).not.toContain("--secret-lsp-arg");

    const missing = join(home, "lsp-missing.json");
    writeFileSync(
      missing,
      JSON.stringify({ servers: [{ name: "ruby", command: "definitely-not-a-language-server-xyz", extensions: [".rb"] }] }),
    );
    const missingReport = runDoctor({ ...base, lspConfig: missing });
    const missingCheck = missingReport.checks.find((c) => c.label === "lsp");
    expect(missingCheck?.status).toBe("warn");
    expect(missingCheck?.detail).toContain("ruby (missing)");
    expect(missingReport.exitCode).toBe(0);

    const bad = join(home, "bad-lsp.json");
    writeFileSync(bad, "{not json");
    const badReport = runDoctor({ ...base, lspConfig: bad });
    const badCheck = badReport.checks.find((c) => c.label === "lsp");
    expect(badCheck?.status).toBe("fail");
    expect(badCheck?.detail).toContain("--lsp-config");
    expect(badReport.exitCode).toBe(1);
  });
});

describe("mcp config check", () => {
  it("validates --mcp-config files, reports server names, and never prints secrets", () => {
    const home = tempDir();
    const good = join(home, "mcp.json");
    writeFileSync(
      good,
      JSON.stringify({
        mcpServers: {
          demo: { command: "node", args: ["server.js"], env: { TOKEN: "mcp-secret-value" } },
          docs: { url: "https://example.test/mcp", headers: { Authorization: "Bearer mcp-secret-value" } },
        },
      }),
    );
    const base = { env: HUB_ENV, home, nodeVersion: "22.23.1", engines: ">=22.0.0", lspServerPath: null };
    const goodReport = runDoctor({ ...base, mcpConfig: [good] });
    const check = goodReport.checks.find((c) => c.label === "mcp config");
    expect(check?.status).toBe("ok");
    expect(check?.detail).toContain("2 server(s): demo, docs");
    expect(formatDoctorReport(goodReport)).not.toContain("mcp-secret-value");

    const bad = join(home, "bad-mcp.json");
    writeFileSync(bad, "{not json");
    const badReport = runDoctor({ ...base, mcpConfig: [bad] });
    const badCheck = badReport.checks.find((c) => c.label === "mcp config");
    expect(badCheck?.status).toBe("fail");
    expect(badCheck?.detail).toContain("not valid JSON");
    expect(badReport.exitCode).toBe(1);
  });
});

describe("hooks settings check", () => {
  it("validates ~/.auriga/settings.json, counts hooks without printing commands, and warns on invalid JSON", () => {
    const home = tempDir();
    const aurigaDir = join(home, ".auriga");
    const base = { env: HUB_ENV, home, nodeVersion: "22.23.1", engines: ">=22.0.0", lspServerPath: null };
    const missingReport = runDoctor(base);
    const missingCheck = missingReport.checks.find((c) => c.label === "hooks");
    expect(missingCheck?.status).toBe("ok");
    expect(missingCheck?.detail).toContain("no settings file");

    const settingsPath = join(aurigaDir, "settings.json");
    // mkdir through sessionDirCheck normally; create directly before writing.
    runDoctor(base);
    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: "run_shell", hooks: [{ type: "command", command: "echo secret-hook-token" }] },
          ],
          Stop: [{ hooks: [{ type: "command", command: "echo done", timeout: 5 }] }],
        },
      }),
    );
    const goodReport = runDoctor(base);
    const goodCheck = goodReport.checks.find((c) => c.label === "hooks");
    expect(goodCheck?.status).toBe("ok");
    expect(goodCheck?.detail).toContain("2 event(s), 2 command(s)");
    expect(formatDoctorReport(goodReport)).not.toContain("secret-hook-token");

    writeFileSync(settingsPath, "{not json");
    const badReport = runDoctor(base);
    const badCheck = badReport.checks.find((c) => c.label === "hooks");
    expect(badCheck?.status).toBe("warn");
    expect(badCheck?.detail).toContain("not valid JSON");
    expect(badReport.exitCode).toBe(0);
  });
});

describe("acpSelfCheck", () => {
  it("completes a handshake with a spawned auriga acp", async () => {
    const check = await acpSelfCheck({
      entry: cliEntry,
      cwd: tempDir(),
      env: isolatedEnv(tempDir()),
      timeoutMs: 20000,
    });
    expect(check.status).toBe("ok");
    expect(check.detail).toContain("protocolVersion 1");
    expect(check.detail).toContain("loadSession=true");
    expect(check.detail).toContain("authMethods: model-config");
  }, 60_000);

  it("fails when the entry cannot serve ACP", async () => {
    const check = await acpSelfCheck({ entry: join(tempDir(), "missing.js"), timeoutMs: 10000 });
    expect(check.status).toBe("fail");
  }, 30_000);
});

describe("auriga doctor", () => {
  it("exits 0 when every check passes", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["doctor"], isolatedEnv(home, HUB_ENV), ws);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("[ok] node:");
    expect(res.stdout).toContain("[ok] model config:");
    expect(res.stdout).toContain("[ok] session dir:");
    expect(res.stdout).toMatch(/\[(ok|warn)\] sandbox: /);
    expect(res.stdout).toMatch(/\[(ok|warn)\] lsp: /);
    expect(res.stdout).toMatch(/\[(ok|warn|fail)\] mcp config: /);
    expect(res.stdout).toMatch(/\[(ok|warn)\] hooks: /);
    expect(res.stdout).not.toContain("sekret-token");
  }, 60_000);

  it("exits 1 when --model-config points at a missing file, without printing a token", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["doctor", "--model-config", join(home, "nope.json")], isolatedEnv(home, HUB_ENV), ws);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain("[fail] model config:");
    expect(res.stdout).not.toContain("sekret-token");
  }, 60_000);

  it("reports the ACP handshake with --acp", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["doctor", "--acp"], isolatedEnv(home, HUB_ENV), ws);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("[ok] acp: protocolVersion 1");
    expect(res.stdout).not.toContain("sekret-token");
  }, 60_000);

  it("runs update instead of treating it as a goal", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["update"], isolatedEnv(home, HUB_ENV), ws);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("source checkout");
  }, 60_000);

  it("serves acp over stdio instead of treating it as a goal", async () => {
    const home = tempDir();
    const ws = tempDir();
    // runCli gives the child no stdin, so the server sees end of input at once
    // and exits; what matters is that it started serving and wrote no output
    // that was not an ACP message.
    const res = await runCli(["acp"], isolatedEnv(home, HUB_ENV), ws);
    expect(res.code).toBe(0);
    expect(res.stdout).toBe("");
  }, 60_000);

  it("refuses to serve the scripted demo over acp without --mock", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["acp"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("refusing to serve the scripted demo over ACP");
  }, 60_000);
});
