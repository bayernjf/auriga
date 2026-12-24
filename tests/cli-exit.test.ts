import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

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

  it("runs the mock (not a configured real model) when --mock is passed and model.json exists", async () => {
    const home = tempDir();
    const ws = tempDir();
    mkdirSync(join(home, ".auriga"), { recursive: true });
    // Unreachable upstream: if --mock were ignored this run would fail with exit 1.
    writeFileSync(join(home, ".auriga", "model.json"), JSON.stringify({
      hubUrl: "http://127.0.0.1:9", hubToken: "x", model: "dead",
    }), "utf8");
    const res = await runCli(["-p", "--mock", "--json", "-C", ws, "say hi"], isolatedEnv(home), ws);
    expect(res.code).toBe(0);
    expect(res.stdout).not.toContain('"reason":"error"');
  }, 60_000);

  it("refuses --eval-memory-ab with --mock using exit code 2", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["--eval-memory-ab", "evals/memory-ab", "--mock"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--eval-memory-ab requires a real model");
  }, 60_000);
});
