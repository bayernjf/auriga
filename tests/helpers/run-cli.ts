import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root, from `tests/helpers/`. */
export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const cliEntry = join(repoRoot, "dist", "cli.js");

/**
 * Build the CLI entry the tests spawn. Exit codes and stdout shape are a
 * contract with whatever spawns auriga, so they are checked against the built
 * artifact rather than the TypeScript sources.
 */
export function buildCli(): void {
  const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: repoRoot, stdio: "pipe" });
}

/** Fresh temp directory; the caller is responsible for removing it. */
export function makeTempDir(prefix = "auriga-cli-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const MODEL_ENV_KEYS = ["MODEL_HUB_URL", "MODEL_HUB_TOKEN", "MODEL_HUB_BASE_URL", "MODEL_HUB_API_KEY", "MODEL_NAME"];

/**
 * An environment whose model resolution is fully controlled by the test: no
 * model variables, and a home without `~/.auriga/model.json`.
 */
export function isolatedEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const key of MODEL_ENV_KEYS) delete env[key];
  return { ...env, ...extra };
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run the built CLI as a child process and collect its output and exit code. */
export function runCli(argv: string[], env: NodeJS.ProcessEnv, cwd: string, entry = cliEntry): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entry, ...argv], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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
