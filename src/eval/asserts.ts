import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { CheckResult, EvalContext } from "./types.js";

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
export function runHiddenTest(spec: HiddenTestSpec, workspace: string): HiddenTestOutcome {
  const target = join(workspace, spec.path);
  const timeoutMs = spec.timeoutMs ?? 180_000;
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, spec.content, "utf8");
    execFileSync(`${spec.command ?? DEFAULT_HIDDEN_TEST_COMMAND} ${spec.path}`, {
      cwd: workspace,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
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
  return ({ workspace }: EvalContext): CheckResult => {
    const outcome = runHiddenTest(spec, workspace);
    if (outcome.passed) return true;
    return {
      passed: false,
      ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
      ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
    };
  };
}
