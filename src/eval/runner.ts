import { mkdtempSync, rmSync } from "node:fs";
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

export interface EvalSuiteOptions {
  budget?: ImprovementBudget;
  /** Create the isolated workspace for one case (defaults to a temp directory). */
  makeWorkspace?: (caseName: string) => string;
  /** Remove a case workspace afterwards (defaults to recursive removal). */
  cleanupWorkspace?: (dir: string) => void;
}

const defaultMakeWorkspace = (caseName: string): string =>
  mkdtempSync(join(tmpdir(), `auriga-eval-${caseName.replace(/[^a-z0-9-]/gi, "-")}-`));

const defaultCleanupWorkspace = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
};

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
  const make = options.makeWorkspace ?? defaultMakeWorkspace;
  const cleanup = options.cleanupWorkspace ?? defaultCleanupWorkspace;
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
