import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";
import { BudgetTracker, type ImprovementBudget } from "../improvement/budget.js";
import type { EvalCase } from "./eval-set.js";

/** One executed case: the run outcome plus its wall-clock cost. */
export interface EvalRun {
  term: Termination;
  events: LogEvent[];
  elapsedMs: number;
}

export type RunCase = (goal: string) => Promise<EvalRun>;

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

/** Run every case and aggregate pass rate + turn/time cost (rsi.md §5). */
export async function runEvalSet(cases: EvalCase[], run: RunCase, budget?: ImprovementBudget): Promise<EvalSummary> {
  const tracker = budget ? new BudgetTracker(budget) : undefined;
  const results: EvalResult[] = [];
  for (const c of cases) {
    const r = await run(c.goal);
    tracker?.consume(r.term.turns, r.elapsedMs);
    results.push({
      caseName: c.name,
      passed: c.pass(r.term, r.events),
      turns: r.term.turns,
      elapsedMs: r.elapsedMs,
    });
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
