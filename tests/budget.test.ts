import { describe, expect, it } from "vitest";
import {
  BudgetExceeded,
  BudgetTracker,
  reviewBudgetPlan,
  type ImprovementBudget,
} from "../src/improvement/budget.js";
import { runEvalSet, type EvalSuiteOptions, type RunCase } from "../src/eval/runner.js";
import type { EvalCase } from "../src/eval/eval-set.js";

const budget: ImprovementBudget = {
  maxRuns: 2,
  maxTurnsPerRun: 5,
  maxTotalElapsedMs: 100,
};

describe("BudgetTracker", () => {
  it("tracks consumed runs and time", () => {
    const t = new BudgetTracker(budget);
    t.consume(3, 40);
    t.consume(4, 50);
    expect(t.runsUsed).toBe(2);
    expect(t.elapsedMsUsed).toBe(90);
  });

  it("hard-stops when the run count is exceeded", () => {
    const t = new BudgetTracker(budget);
    t.consume(1, 1);
    t.consume(1, 1);
    expect(() => t.consume(1, 1)).toThrow(BudgetExceeded);
  });

  it("hard-stops when a run exceeds its turn budget", () => {
    const t = new BudgetTracker(budget);
    expect(() => t.consume(6, 1)).toThrow(BudgetExceeded);
  });

  it("hard-stops when accumulated time is exceeded", () => {
    const t = new BudgetTracker(budget);
    expect(() => t.consume(1, 101)).toThrow(BudgetExceeded);
  });

  it("hard-stops when accumulated tokens exceed the ceiling", () => {
    const t = new BudgetTracker({ ...budget, maxTotalTokens: 100 });
    t.consume(1, 1, 60);
    expect(t.tokensUsed).toBe(60);
    expect(() => t.consume(1, 1, 41)).toThrow(/token budget/);
  });

  it("counts runs that reported no usage without capping them", () => {
    const t = new BudgetTracker({ ...budget, maxTotalTokens: 10 });
    t.consume(1, 1);
    expect(t.runsWithoutUsage).toBe(1);
    expect(t.tokensUsed).toBe(0);
    expect(() => t.consume(1, 1)).not.toThrow();
  });

  it("never caps tokens when no ceiling is configured", () => {
    const t = new BudgetTracker(budget);
    t.consume(1, 1, 10_000_000);
    expect(t.tokensUsed).toBe(10_000_000);
  });
});

describe("reviewBudgetPlan", () => {
  const plan = { runs: 12, childMaxTurns: 20, worstCaseMs: 900_000 };

  it("reports nothing when the plan fits", () => {
    expect(reviewBudgetPlan({ maxRuns: 20, maxTurnsPerRun: 50, maxTotalElapsedMs: 1_800_000 }, plan)).toEqual([]);
  });

  it("blocks a plan that cannot fit the run or turn budget", () => {
    const problems = reviewBudgetPlan({ maxRuns: 6, maxTurnsPerRun: 10, maxTotalElapsedMs: 1_800_000 }, plan);
    expect(problems.filter((p) => p.blocking).map((p) => p.dimension)).toEqual(["runs", "turns"]);
  });

  it("warns without blocking when only the worst case exceeds the time budget", () => {
    const problems = reviewBudgetPlan({ maxRuns: 20, maxTurnsPerRun: 50, maxTotalElapsedMs: 300_000 }, plan);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.dimension).toBe("time");
    expect(problems[0]!.blocking).toBe(false);
  });

  it("skips the time check when the worst case is unknown", () => {
    const problems = reviewBudgetPlan(
      { maxRuns: 20, maxTurnsPerRun: 50, maxTotalElapsedMs: 1 },
      { runs: 1, childMaxTurns: 1 },
    );
    expect(problems).toEqual([]);
  });
});

describe("runEvalSet budget", () => {
  it("propagates a BudgetExceeded from the eval loop", async () => {
    const cases: EvalCase[] = [
      { name: "a", goal: "g1", check: () => true },
      { name: "b", goal: "g2", check: () => true },
      { name: "c", goal: "g3", check: () => true },
    ];
    const run: RunCase = async () => ({ term: { reason: "completed", turns: 1, lastOutput: "" }, events: [], elapsedMs: 10 });
    const options: EvalSuiteOptions = {
      budget: { maxRuns: 2, maxTurnsPerRun: 5, maxTotalElapsedMs: 1000 },
      cleanupWorkspace: () => {},
    };
    await expect(runEvalSet(cases, run, options)).rejects.toThrow(BudgetExceeded);
  });

  it("charges the tokens a run reported against the ceiling", async () => {
    const cases: EvalCase[] = [
      { name: "a", goal: "g1", check: () => true },
      { name: "b", goal: "g2", check: () => true },
    ];
    const run: RunCase = async () => ({
      term: { reason: "completed", turns: 1, lastOutput: "" },
      events: [],
      elapsedMs: 10,
      usage: { promptTokens: 60, completionTokens: 40, totalTokens: 100 },
    });
    const options: EvalSuiteOptions = {
      budget: { maxRuns: 5, maxTurnsPerRun: 5, maxTotalElapsedMs: 1000, maxTotalTokens: 150 },
      cleanupWorkspace: () => {},
    };
    await expect(runEvalSet(cases, run, options)).rejects.toThrow(/token budget/);
  });

  it("charges a timed-out case for the wall clock it burned", async () => {
    const cases: EvalCase[] = [{ name: "a", goal: "g1", check: () => true }];
    const run: RunCase = (_goal, _workspace, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    const options: EvalSuiteOptions = {
      budget: { maxRuns: 5, maxTurnsPerRun: 5, maxTotalElapsedMs: 5 },
      caseTimeoutMs: 20,
      cleanupWorkspace: () => {},
    };
    await expect(runEvalSet(cases, run, options)).rejects.toThrow(/time budget/);
  });
});
