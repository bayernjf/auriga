import { mkdtempSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { Termination, TokenUsage } from "../types.js";
import { addUsage } from "../model/usage.js";
import { BudgetTracker, type ImprovementBudget } from "../improvement/budget.js";
import type { EvalCase } from "./eval-set.js";

/** One executed case: the run outcome, its log, and its wall-clock cost. */
export interface EvalRun {
  term: Termination;
  events: LogEvent[];
  elapsedMs: number;
  /** Token usage for the run, when the provider reported it. */
  usage?: TokenUsage;
}

/**
 * A run bound to one case's goal and its isolated workspace. The optional
 * signal is aborted when the case exceeds `caseTimeoutMs`, so a run that
 * implements it (the CLI eval command kills its child process) stops early.
 */
export type RunCase = (goal: string, workspace: string, signal?: AbortSignal) => Promise<EvalRun>;

export interface EvalResult {
  caseName: string;
  passed: boolean;
  turns: number;
  elapsedMs: number;
  /** Attempts spent on this case (1 unless a retryable error was retried). */
  attempts: number;
  /** True when the case hit `caseTimeoutMs` and never produced a verdict. */
  timedOut: boolean;
  /** Token usage for the recorded attempt, when reported. */
  usage?: TokenUsage;
  /** Termination reason of the recorded attempt, when there was one. */
  reason?: string;
  /** Tail of the run's final output; the first thing worth reading on a FAIL. */
  lastOutput?: string;
}

export interface EvalSummary {
  passRate: number;
  totalTurns: number;
  totalElapsedMs: number;
  /** Summed tokens across cases that reported usage; absent when none did. */
  totalUsage?: TokenUsage;
  results: EvalResult[];
}

export interface RepoWorkspace {
  /** Local git repo path to checkout each case's workspace from. */
  path: string;
  /** Branch/commit to checkout (defaults to HEAD). */
  ref?: string;
  /** Directories to symlink from the repo into the worktree (e.g. node_modules). */
  linkDirs?: string[];
}

export interface EvalSuiteOptions {
  budget?: ImprovementBudget;
  /** Abort a case that runs longer than this; the case is recorded as failed. */
  caseTimeoutMs?: number;
  /** Extra attempts for a case whose run ended in a retryable error (default 0). */
  retries?: number;
  /** Decides whether a failed run is worth retrying; defaults to network errors. */
  retryable?: (term: Termination) => boolean;
  /** Called once per case with the recorded result (CLI progress lines). */
  onResult?: (result: EvalResult) => void;
  /** Create the isolated workspace for one case (defaults to a temp directory). */
  makeWorkspace?: (caseName: string) => string;
  /** Remove a case workspace afterwards (defaults to recursive removal). */
  cleanupWorkspace?: (dir: string) => void;
  /** Checkout each case's workspace from a real git repo (real-codebase eval). */
  repo?: RepoWorkspace;
}

const defaultMakeWorkspace = (caseName: string): string =>
  mkdtempSync(join(tmpdir(), `auriga-eval-${caseName.replace(/[^a-z0-9-]/gi, "-")}-`));

const defaultCleanupWorkspace = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
};

/** Checkout a detached worktree from a local git repo, then symlink heavy dirs. */
function makeGitWorkspace(repo: RepoWorkspace, caseName: string): string {
  const dir = mkdtempSync(join(tmpdir(), `auriga-eval-${caseName.replace(/[^a-z0-9-]/gi, "-")}-`));
  const args = ["-C", repo.path, "worktree", "add", "--detach", dir];
  if (repo.ref) args.push(repo.ref);
  execFileSync("git", args, { stdio: "ignore" });
  for (const d of repo.linkDirs ?? ["node_modules"]) {
    const src = join(repo.path, d);
    if (existsSync(src)) symlinkSync(src, join(dir, d), "dir");
  }
  return dir;
}

function cleanupGitWorkspace(repo: RepoWorkspace): (dir: string) => void {
  return (dir: string): void => {
    try {
      execFileSync("git", ["-C", repo.path, "worktree", "remove", "--force", dir], { stdio: "ignore" });
    } catch {
      // Best-effort: the tmpdir removal below still cleans the files.
    }
    rmSync(dir, { recursive: true, force: true });
  };
}

const RETRYABLE_ERROR =
  /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network error|model request failed: (429|5\d\d)/i;

/**
 * Default retry policy: only infrastructure-looking failures. A run that ended
 * for a real reason (tool denied, max turns, a failing check) is never retried —
 * that would just buy the same answer twice.
 */
export function isRetryableError(term: Termination): boolean {
  return term.reason === "error" && RETRYABLE_ERROR.test(term.lastOutput);
}

/** Race one run against the case timeout; `timedOut` means no run result. */
async function runWithTimeout(
  goal: string,
  workspace: string,
  run: RunCase,
  timeoutMs: number | undefined,
): Promise<{ run?: EvalRun; timedOut: boolean }> {
  if (timeoutMs === undefined) return { run: await run(goal, workspace), timedOut: false };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  const pending = run(goal, workspace, controller.signal);
  // A late rejection after the timeout already won must not crash the suite.
  pending.catch(() => undefined);
  try {
    const outcome = await Promise.race([pending, timeout]);
    // Decide on the timer, not on who won the race: a run that resolves
    // because it saw the abort is still a timeout, and its partial state must
    // not be graded.
    if (timedOut || outcome === "timeout") return { timedOut: true };
    return { run: outcome, timedOut: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run every case in its own workspace and aggregate pass rate + turn/time/token
 * cost (rsi.md §5). Each `check` sees that workspace, so a case asserts real
 * side effects instead of trusting the model's self-report.
 */
export async function runEvalSet(
  cases: EvalCase[],
  run: RunCase,
  options: EvalSuiteOptions = {},
): Promise<EvalSummary> {
  const tracker = options.budget ? new BudgetTracker(options.budget) : undefined;
  const make = options.makeWorkspace ?? (options.repo ? (n: string) => makeGitWorkspace(options.repo!, n) : defaultMakeWorkspace);
  const cleanup = options.cleanupWorkspace ?? (options.repo ? cleanupGitWorkspace(options.repo) : defaultCleanupWorkspace);
  const results: EvalResult[] = [];

  const retries = options.retries ?? 0;
  const retryable = options.retryable ?? isRetryableError;

  for (const c of cases) {
    let attempts = 0;
    let recorded: EvalResult | undefined;
    while (recorded === undefined) {
      attempts += 1;
      // A retry gets a fresh workspace: the previous attempt may have left
      // half-written files behind, and a retry must not inherit them.
      const workspace = make(c.name);
      try {
        c.setup?.(workspace);
        const outcome = await runWithTimeout(c.goal, workspace, run, options.caseTimeoutMs);
        if (outcome.timedOut || !outcome.run) {
          recorded = {
            caseName: c.name,
            passed: false,
            turns: 0,
            elapsedMs: options.caseTimeoutMs ?? 0,
            attempts,
            timedOut: true,
            reason: "timeout",
          };
          break;
        }
        const r = outcome.run;
        tracker?.consume(r.term.turns, r.elapsedMs);
        const passed = await c.check({ term: r.term, events: r.events, workspace });
        const usage = r.usage ?? r.term.usage;
        recorded = {
          caseName: c.name,
          passed,
          turns: r.term.turns,
          elapsedMs: r.elapsedMs,
          attempts,
          timedOut: false,
          reason: r.term.reason,
          lastOutput: r.term.lastOutput.slice(-500),
          ...(usage !== undefined ? { usage } : {}),
        };
        if (!retryable(r.term) || attempts > retries) break;
        recorded = undefined; // retryable infrastructure error: run it again
      } finally {
        cleanup(workspace);
      }
    }
    results.push(recorded);
    options.onResult?.(recorded);
  }

  const passed = results.filter((r) => r.passed).length;
  const withUsage = results.flatMap((r) => (r.usage ? [r.usage] : []));
  const totalUsage = withUsage.length > 0 ? withUsage.reduce(addUsage) : undefined;
  return {
    passRate: cases.length === 0 ? 0 : passed / cases.length,
    totalTurns: results.reduce((a, r) => a + r.turns, 0),
    totalElapsedMs: results.reduce((a, r) => a + r.elapsedMs, 0),
    ...(totalUsage !== undefined ? { totalUsage } : {}),
    results,
  };
}

export interface EvalDiff {
  baseline: EvalSummary;
  candidate: EvalSummary;
  passRateDelta: number;
  turnsDelta: number;
  elapsedMsDelta: number;
  /** Token delta; absent unless both sides reported usage. */
  tokensDelta?: number;
}

/** A/B comparison; positive deltas favour the candidate on pass rate. */
export function compareEval(baseline: EvalSummary, candidate: EvalSummary): EvalDiff {
  const baseTokens = baseline.totalUsage?.totalTokens;
  const candTokens = candidate.totalUsage?.totalTokens;
  return {
    baseline,
    candidate,
    passRateDelta: candidate.passRate - baseline.passRate,
    turnsDelta: candidate.totalTurns - baseline.totalTurns,
    elapsedMsDelta: candidate.totalElapsedMs - baseline.totalElapsedMs,
    ...(baseTokens !== undefined && candTokens !== undefined ? { tokensDelta: candTokens - baseTokens } : {}),
  };
}
