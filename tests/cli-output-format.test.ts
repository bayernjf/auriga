import { afterEach, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-output-format-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function printRun(extraArgs: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const home = tempDir();
  const ws = tempDir();
  return runCli(["-p", "--mock", "-C", ws, ...extraArgs, "say hi"], isolatedEnv(home), ws);
}

describe("--output-format", () => {
  it("prints a single JSON object for json", async () => {
    const res = await printRun(["--output-format", "json"]);
    expect(res.code).toBe(0);
    const lines = res.stdout.trim().split("\n");
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as { reason: string; turns: number };
    expect(parsed.reason).toBe("completed");
    expect(typeof parsed.turns).toBe("number");
  }, 60_000);

  it("prints plain text for text", async () => {
    const res = await printRun(["--output-format", "text"]);
    expect(res.code).toBe(0);
    expect(() => JSON.parse(res.stdout)).toThrow();
    expect(res.stdout).toContain("Done.");
  }, 60_000);

  it("keeps --json as an alias for json", async () => {
    const res = await printRun(["--json"]);
    expect(res.code).toBe(0);
    expect((JSON.parse(res.stdout.trim()) as { reason: string }).reason).toBe("completed");
  }, 60_000);

  it("accepts --json together with --output-format json", async () => {
    const res = await printRun(["--json", "--output-format", "json"]);
    expect(res.code).toBe(0);
  }, 60_000);

  it("exits 2 when --json conflicts with --output-format text", async () => {
    const res = await printRun(["--json", "--output-format", "text"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("conflicts with --output-format text");
  }, 60_000);

  it("writes newline-delimited JSON for stream-json, nothing else", async () => {
    const res = await printRun(["--output-format", "stream-json"]);
    expect(res.code).toBe(0);
    const lines = res.stdout.trim().split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
    expect(res.stderr).not.toContain("turns=");
  }, 60_000);

  it("exits 2 for an unknown format", async () => {
    const res = await printRun(["--output-format", "xml"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('unknown value "xml"');
  }, 60_000);

  it("exits 2 when the value is missing", async () => {
    const home = tempDir();
    const ws = tempDir();
    // The flag takes the next token, so a missing value only happens when it ends the argv.
    const res = await runCli(["-p", "--mock", "-C", ws, "--output-format"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--output-format requires a value");
  }, 60_000);
});
