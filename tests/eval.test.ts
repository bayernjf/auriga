import { describe, expect, it } from "vitest";
import { BASELINE_EVAL_SET, type EvalCase } from "../src/eval/eval-set.js";
import { compareEval, runEvalSet, type RunCase } from "../src/eval/runner.js";

describe("BASELINE_EVAL_SET", () => {
  it("ships a non-empty set of well-formed cases", () => {
    expect(BASELINE_EVAL_SET.length).toBeGreaterThan(0);
    for (const c of BASELINE_EVAL_SET) {
      expect(c.name).toBeTruthy();
      expect(c.goal).toBeTruthy();
      expect(typeof c.pass).toBe("function");
    }
  });
});

describe("runEvalSet", () => {
  const cases: EvalCase[] = [
    { name: "a", goal: "goal-a", pass: (t) => t.reason === "completed" },
    { name: "b", goal: "goal-b", pass: (t) => t.reason === "completed" },
    { name: "c", goal: "goal-c", pass: (t) => t.reason === "completed" },
  ];

  const run: RunCase = async (goal) => {
    if (goal === "goal-a") return { term: { reason: "completed", turns: 2, lastOutput: "ok" }, events: [], elapsedMs: 10 };
    if (goal === "goal-b") return { term: { reason: "max_turns", turns: 5, lastOutput: "" }, events: [], elapsedMs: 20 };
    return { term: { reason: "completed", turns: 1, lastOutput: "ok" }, events: [], elapsedMs: 30 };
  };

  it("aggregates pass rate and turn/time cost", async () => {
    const summary = await runEvalSet(cases, run);
    expect(summary.passRate).toBeCloseTo(2 / 3);
    expect(summary.totalTurns).toBe(8);
    expect(summary.totalElapsedMs).toBe(60);
    expect(summary.results.map((r) => r.passed)).toEqual([true, false, true]);
  });

  it("returns a zero pass rate for an empty set", async () => {
    const summary = await runEvalSet([], run);
    expect(summary.passRate).toBe(0);
    expect(summary.results).toEqual([]);
  });
});

describe("compareEval", () => {
  it("computes pass-rate and cost deltas between baseline and candidate", async () => {
    const cases: EvalCase[] = [{ name: "a", goal: "g", pass: () => true }];
    const run: RunCase = async () => ({ term: { reason: "completed", turns: 2, lastOutput: "" }, events: [], elapsedMs: 10 });
    const baseline = await runEvalSet(cases, run);

    const candidate = {
      passRate: 1,
      totalTurns: 6,
      totalElapsedMs: 50,
      results: baseline.results,
    };
    const diff = compareEval(baseline, candidate);
    expect(diff.passRateDelta).toBeCloseTo(0);
    expect(diff.turnsDelta).toBe(4);
    expect(diff.elapsedMsDelta).toBe(40);
  });
});
