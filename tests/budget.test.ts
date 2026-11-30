import { describe, expect, it } from "vitest";
import { BudgetExceeded, BudgetTracker, type ImprovementBudget } from "../src/improvement/budget.js";
import { runEvalSet, type RunCase } from "../src/eval/runner.js";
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
});

describe("runEvalSet budget", () => {
  it("propagates a BudgetExceeded from the eval loop", async () => {
    const cases: EvalCase[] = [
      { name: "a", goal: "g1", pass: () => true },
      { name: "b", goal: "g2", pass: () => true },
      { name: "c", goal: "g3", pass: () => true },
    ];
    const run: RunCase = async () => ({ term: { reason: "completed", turns: 1, lastOutput: "" }, events: [], elapsedMs: 10 });
    await expect(runEvalSet(cases, run, { maxRuns: 2, maxTurnsPerRun: 5, maxTotalElapsedMs: 1000 })).rejects.toThrow(BudgetExceeded);
  });
});
