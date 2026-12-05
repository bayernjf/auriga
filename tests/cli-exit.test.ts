import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliEntry = join(repoRoot, "dist", "cli.js");

/** The exit codes are a contract with whatever spawns auriga, so test the built entry. */
beforeAll(() => {
  const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: repoRoot, stdio: "pipe" });
}, 180_000);

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-exit-"));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const MODEL_ENV_KEYS = ["MODEL_HUB_URL", "MODEL_HUB_TOKEN", "MODEL_HUB_BASE_URL", "MODEL_HUB_API_KEY", "MODEL_NAME"];

/** A home without `~/.auriga/model.json`, so model resolution is fully controlled by the test. */
function isolatedEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const key of MODEL_ENV_KEYS) delete env[key];
  return { ...env, ...extra };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(argv: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliEntry, ...argv], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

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
