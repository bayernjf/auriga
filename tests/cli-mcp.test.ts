import { describe, expect, it, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-cli-mcp-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("--mcp-config", () => {
  it("exits 2 when a config names a transport auriga cannot speak", async () => {
    const dir = makeDir();
    const config = join(dir, "mcp.json");
    writeFileSync(config, JSON.stringify({ mcpServers: { fs: { type: "http", url: "https://x" } } }));

    const result = await runCli(
      ["-p", "--mock", "--mcp-config", config, "goal"],
      isolatedEnv(makeDir()),
      dir,
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("only stdio MCP servers are supported");
  });

  it("exits 2 when a config file cannot be read", async () => {
    const dir = makeDir();
    const result = await runCli(
      ["-p", "--mock", "--mcp-config", join(dir, "missing.json"), "goal"],
      isolatedEnv(makeDir()),
      dir,
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("not readable");
  });

  it("starts the configured servers and closes them with the run", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const config = join(dir, "mcp.json");
    writeFileSync(
      config,
      JSON.stringify({
        mcpServers: { mock: { command: process.execPath, args: [serverPath] } },
      }),
    );

    const result = await runCli(
      ["-p", "--mock", "--mcp-config", config, "goal"],
      isolatedEnv(makeDir()),
      dir,
    );
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain("failed to start");
  });
});
