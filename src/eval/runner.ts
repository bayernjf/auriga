import { mkdtempSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";
import { BudgetTracker, type ImprovementBudget } from "../improvement/budget.js";
import type { EvalCase } from "./eval-set.js";

/** One executed case: the run outcome, its log, and its wall-clock cost. */
export interface EvalRun {
  term: Termination;
  events: LogEvent[];
  elapsedMs: number;
}

/** A run bound to one case's goal and its isolated workspace. */
export type RunCase = (goal: string, workspace: string) => Promise<EvalRun>;

export interface EvalResult {
  caseName: string;
  passed: boolean;
  turns: number;
  elapsedMs: number;
}

export interface EvalSummary {
  passRate: number;
  totalTurns: number;
  totalElapsedMs: number;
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

/**
 * Run every case in its own workspace and aggregate pass rate + turn/time cost
 * (rsi.md §5). Each `check` sees that workspace, so a case asserts real side
 * effects instead of trusting the model's self-report.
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

  for (const c of cases) {
    const workspace = make(c.name);
    try {
      c.setup?.(workspace);
      const r = await run(c.goal, workspace);
      tracker?.consume(r.term.turns, r.elapsedMs);
      const passed = await c.check({ term: r.term, events: r.events, workspace });
      results.push({ caseName: c.name, passed, turns: r.term.turns, elapsedMs: r.elapsedMs });
    } finally {
      cleanup(workspace);
    }
  }

  const passed = results.filter((r) => r.passed).length;
  return {
    passRate: cases.length === 0 ? 0 : passed / cases.length,
    totalTurns: results.reduce((a, r) => a + r.turns, 0),
    totalElapsedMs: results.reduce((a, r) => a + r.elapsedMs, 0),
    results,
  };
}

export interface EvalDiff {
  baseline: EvalSummary;
  candidate: EvalSummary;
  passRateDelta: number;
  turnsDelta: number;
  elapsedMsDelta: number;
}

/** A/B comparison; positive deltas favour the candidate on pass rate. */
export function compareEval(baseline: EvalSummary, candidate: EvalSummary): EvalDiff {
  return {
    baseline,
    candidate,
    passRateDelta: candidate.passRate - baseline.passRate,
    turnsDelta: candidate.totalTurns - baseline.totalTurns,
    elapsedMsDelta: candidate.totalElapsedMs - baseline.totalElapsedMs,
  };
}
