import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { buildCli, isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

beforeAll(() => {
  buildCli();
}, 180_000);

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-exit-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("exit codes", () => {
  it("exits 0 when a print run completes", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "say hi"], isolatedEnv(home), ws);
    expect(res.code).toBe(0);
  }, 60_000);

  it("exits 1 when the run does not finish normally", async () => {
    const home = tempDir();
    const ws = tempDir();
    // A dead port on localhost fails the model call without touching the network.
    const env = isolatedEnv(home, { MODEL_HUB_URL: "http://127.0.0.1:9", MODEL_HUB_TOKEN: "x" });
    const res = await runCli(["-p", "--json", "-C", ws, "say hi"], env, ws);
    expect(res.code).toBe(1);
    expect(res.stdout).toContain('"reason":"error"');
  }, 60_000);

  it("exits 2 on an unknown option", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--nope", "say hi"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("unknown option: --nope");
  }, 60_000);

  it("exits 2 when print mode has no real model and no --mock", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "-C", ws, "say hi"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("refusing to run the scripted demo");
  }, 60_000);
});
