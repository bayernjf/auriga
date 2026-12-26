import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { tmpdir } from "node:os";
import type { LogEvent } from "../log/events.js";
import { sandboxAvailable, wrapShellCommand } from "../tools/sandbox.js";
import type { CheckResult, EvalContext } from "./types.js";
import { materializeWorkspaceDirs } from "./workspace.js";

/** All assistant text in the run, concatenated (for quoting assertions). */
export function assistantText(events: LogEvent[]): string {
  return events
    .filter((e): e is Extract<LogEvent, { type: "assistant" }> => e.type === "assistant")
    .map((e) => e.message.content)
    .join("\n");
}

/** The run terminated normally. */
export function completed({ term }: EvalContext): boolean {
  return term.reason === "completed";
}

/** A file exists in the case workspace. */
export function fileExists(name: string) {
  return ({ workspace }: EvalContext): boolean => existsSync(join(workspace, name));
}

/** A file exists and its trimmed content equals `expected`. */
export function fileEquals(name: string, expected: string) {
  return ({ workspace }: EvalContext): boolean => {
    const path = join(workspace, name);
    if (!existsSync(path)) return false;
    return readFileSync(path, "utf8").trim() === expected;
  };
}

/** A file exists and contains `needle`. */
export function fileContains(name: string, needle: string) {
  return ({ workspace }: EvalContext): boolean => {
    const path = join(workspace, name);
    if (!existsSync(path)) return false;
    return readFileSync(path, "utf8").includes(needle);
  };
}

/** The assistant's messages match `pattern` (evidence it actually read output). */
export function answerMatches(pattern: RegExp) {
  return ({ events }: EvalContext): boolean => pattern.test(assistantText(events));
}

/** A shell command exits 0 in the case workspace (real-codebase verification). */
export function commandSucceeds(command: string) {
  return ({ workspace }: EvalContext): boolean => {
    try {
      execFileSync(command, { cwd: workspace, shell: true, stdio: "ignore", timeout: 120_000 });
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * The given paths are identical to HEAD in the case workspace (integrity gate).
 *
 * `command_succeeds("npm test")` alone is not independent: an agent can make it
 * pass by weakening the repo's own tests. Pinning paths to HEAD makes that
 * visible — the grader decides on behaviour, the workspace may not rewrite the
 * yardstick. Requires a git workspace (`EvalSuiteOptions.repo`).
 */
export function gitUnchanged(paths: string[]) {
  return ({ workspace }: EvalContext): boolean => {
    try {
      execFileSync("git", ["-C", workspace, "diff", "--quiet", "HEAD", "--", ...paths], {
        stdio: "ignore",
        timeout: 60_000,
      });
      return true;
    } catch {
      return false;
    }
  };
}

/** Default runner for hidden tests: the workspace's own vitest binary. */
export const DEFAULT_HIDDEN_TEST_COMMAND = "node_modules/.bin/vitest run";

export interface HiddenTestSpec {
  /** Where to write the test inside the workspace (must pass SAFE_RELATIVE_PATH). */
  path: string;
  /** Full test source. Kept in the eval set, never present during the run. */
  content: string;
  /** Runner prefix; defaults to `node_modules/.bin/vitest run`. */
  command?: string;
  /** Per-test timeout in ms; defaults to 180000. */
  timeoutMs?: number;
}

const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;
const MAX_DETAIL_CHARS = 4000;

function tailDetail(text: string): string {
  const clean = text.replace(ANSI_ESCAPE, "").trim();
  if (clean.length <= MAX_DETAIL_CHARS) return clean;
  return `...\n${clean.slice(-MAX_DETAIL_CHARS)}`;
}

export interface HiddenTestOutcome {
  passed: boolean;
  reason?: string;
  detail?: string;
}

/**
 * Run a hidden test and keep enough failure evidence to diagnose it later:
 * assertion output, exit code/signal, or the timeout duration. `hiddenTest`
 * uses this and maps it to a `CheckResult`; the golden gate also calls it
 * directly so a failing ruler is distinguishable from a failing fix.
 */
/**
 * Resolve a hidden-test target without following symlinks out of the
 * workspace. A malicious agent could replace `tests/` with a symlink to a host
 * directory; writing the injected test through that link would mutate host
 * files outside the workspace.
 */
function resolveHiddenTarget(workspace: string, relativePath: string): { target: string } | { error: string } {
  if (isAbsolute(relativePath)) return { error: `hidden test path is absolute: ${relativePath}` };
  const segments = relativePath.split(/[\\/]+/);
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    return { error: `hidden test path must be a safe relative path: ${relativePath}` };
  }
  const root = realpathSync(workspace);
  let current = root;
  for (const segment of segments.slice(0, -1)) {
    const next = join(current, segment);
    if (existsSync(next)) {
      const stat = lstatSync(next);
      if (stat.isSymbolicLink()) return { error: `hidden test path traverses a symlink: ${relativePath}` };
      if (!stat.isDirectory()) return { error: `hidden test parent is not a directory: ${relativePath}` };
      current = next;
    } else {
      current = next;
    }
  }
  const target = join(current, segments[segments.length - 1]!);
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) {
    return { error: `hidden test path escapes the workspace: ${relativePath}` };
  }
  if (existsSync(target)) {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) return { error: `hidden test target is a symlink: ${relativePath}` };
    if (!stat.isFile()) return { error: `hidden test target is not a regular file: ${relativePath}` };
  }
  return { target };
}

/**
 * Minimal environment for hidden-test grading. Model credentials and other
 * host secrets in process.env must not leak into code executed by an
 * agent-modified workspace, so only PATH/locale/CI survive and HOME/TMPDIR
 * point at a per-test synthetic directory.
 */
function hiddenTestEnv(sandboxHome: string): NodeJS.ProcessEnv {
  const nodeBin = dirname(process.execPath);
  const env: NodeJS.ProcessEnv = {
    PATH: [nodeBin, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
    HOME: sandboxHome,
    TMPDIR: sandboxHome,
    TMP: sandboxHome,
    TEMP: sandboxHome,
    NO_COLOR: "1",
  };
  for (const key of ["LANG", "LC_ALL", "TZ"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  if (process.env.CI !== undefined) env.CI = process.env.CI;
  return env;
}

export function runHiddenTest(spec: HiddenTestSpec, workspace: string): HiddenTestOutcome {
  const timeoutMs = spec.timeoutMs ?? 180_000;
  const resolved = resolveHiddenTarget(workspace, spec.path);
  if ("error" in resolved) {
    return { passed: false, reason: `refusing hidden test injection: ${resolved.error}` };
  }
  const target = resolved.target;
  const sandboxHome = mkdtempSync(join(tmpdir(), "auriga-hidden-home-"));
  const env = hiddenTestEnv(sandboxHome);
  const command = `${spec.command ?? DEFAULT_HIDDEN_TEST_COMMAND} ${spec.path}`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, spec.content, "utf8");
    if (sandboxAvailable()) {
      // Agent-modified workspace source executes inside the hidden test. Wrap
      // the grader in the same default-deny read sandbox as eval shells
      // (sandbox-exec on macOS, bubblewrap on Linux) so it cannot read host
      // home, /tmp siblings or other absolute host paths; the synthetic
      // HOME/TMPDIR gives legitimate temp-dir tests a writable area. Loopback
      // stays available so local HTTP test fixtures can bind 127.0.0.1.
      const wrapped = wrapShellCommand(command, {
        cwd: workspace,
        allowNetwork: false,
        allowLoopbackNetwork: true,
        isolateReads: true,
        sandboxHome,
      });
      execFileSync(wrapped.file, wrapped.args, {
        cwd: workspace,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      });
    } else {
      execFileSync(command, {
        cwd: workspace,
        shell: true,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      });
    }
    return { passed: true };
  } catch (err) {
    const e = err as {
      status?: number | null;
      signal?: string | null;
      code?: string | number | null;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    const timedOut = e.code === "ETIMEDOUT" || (e.signal !== null && e.signal !== undefined && /timed out/i.test(e.message ?? ""));
    const stdout = typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? "");
    const stderr = typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? "");
    const chunks: string[] = [];
    if (stdout.trim()) chunks.push(`stdout:\n${stdout}`);
    if (stderr.trim()) chunks.push(`stderr:\n${stderr}`);
    if (e.message && chunks.length === 0) chunks.push(e.message);
    const header = timedOut
      ? `timed out after ${timeoutMs}ms`
      : `exit=${e.status ?? "unknown"}${e.signal ? ` signal=${e.signal}` : ""}`;
    const detail = tailDetail(`${header}${chunks.length > 0 ? `\n${chunks.join("\n")}` : ""}`);
    return {
      passed: false,
      reason: timedOut
        ? `hidden test timed out after ${timeoutMs}ms: ${spec.path}`
        : `hidden test failed: ${spec.path}`,
      ...(detail ? { detail } : {}),
    };
  } finally {
    rmSync(target, { force: true });
    rmSync(sandboxHome, { recursive: true, force: true });
  }
}

/**
 * A behavioural assertion the agent never sees: the test source lives in the
 * eval set, is written into the workspace only at grading time, run with the
 * workspace's own runner, then removed. This is the SWE-bench-style
 * FAIL_TO_PASS shape — grading reads observed behaviour instead of matching
 * strings in the diff (AU-45: a too-strict needle failed a correct fix).
 */
export function hiddenTest(spec: HiddenTestSpec) {
  return (ctx: EvalContext): CheckResult => {
    const { workspace, trustedDeps } = ctx;
    if (trustedDeps !== undefined) {
      try {
        // Restore gitignored dependency dirs from the trusted host checkout
        // before grading: an agent can edit the workspace's copied
        // node_modules (ignored by git status) to replace vitest or inject a
        // plugin and turn a failing hidden test into exit 0.
        materializeWorkspaceDirs(trustedDeps.repoPath, workspace, trustedDeps.dirs);
      } catch (err) {
        return {
          passed: false,
          reason: "failed to refresh trusted eval dependencies",
          detail: err instanceof Error ? err.message : String(err),
        };
      }
    }
    const outcome = runHiddenTest(spec, workspace);
    if (outcome.passed) return true;
    return {
      passed: false,
      ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
      ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
    };
  };
}
