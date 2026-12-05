import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { buildCli, isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

beforeAll(() => {
  buildCli();
}, 180_000);

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-permission-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function printRun(extraArgs: string[]) {
  const home = tempDir();
  const ws = tempDir();
  return runCli(["-p", "--mock", "-C", ws, ...extraArgs, "say hi"], isolatedEnv(home), ws);
}

describe("permission switch aliases", () => {
  it("behaves like --danger-level 3", async () => {
    const baseline = await printRun(["--danger-level", "3"]);
    const skip = await printRun(["--dangerously-skip-permissions"]);
    const bypass = await printRun(["--permission-mode", "bypassPermissions"]);
    expect(baseline.code).toBe(0);
    expect(skip.code).toBe(baseline.code);
    expect(bypass.code).toBe(baseline.code);
    expect(skip.stdout).toBe(baseline.stdout);
    expect(bypass.stdout).toBe(baseline.stdout);
  }, 60_000);

  it("keeps --permission-mode default at the default level", async () => {
    const res = await printRun(["--permission-mode", "default"]);
    expect(res.code).toBe(0);
  }, 60_000);

  it("exits 2 for any other --permission-mode value", async () => {
    const res = await printRun(["--permission-mode", "acceptEdits"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('unknown value "acceptEdits"');
  }, 60_000);

  it("exits 2 when --permission-mode has no value", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--permission-mode"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--permission-mode requires a value");
  }, 60_000);
});
