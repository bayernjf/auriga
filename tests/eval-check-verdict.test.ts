import { describe, expect, it } from "vitest";
import { runEvalSet, type RunCase } from "../src/eval/runner.js";
import type { EvalCase } from "../src/eval/eval-set.js";

const run: RunCase = async () => ({
  term: { reason: "completed", turns: 2, lastOutput: "done" },
  events: [],
  elapsedMs: 5,
});

const options = { cleanupWorkspace: () => {} };

describe("check verdicts", () => {
  it("keeps the run's termination reason for a boolean check", async () => {
    const cases: EvalCase[] = [{ name: "a", goal: "g", check: () => false }];
    const summary = await runEvalSet(cases, run, options);
    expect(summary.results[0]!.reason).toBe("completed");
  });

  it("prefers the case's own failure reason over the termination reason", async () => {
    const cases: EvalCase[] = [
      { name: "a", goal: "g", check: () => ({ passed: false, reason: "hidden test failed: tests/x.test.ts" }) },
    ];
    const summary = await runEvalSet(cases, run, options);
    expect(summary.results[0]!.passed).toBe(false);
    expect(summary.results[0]!.reason).toBe("hidden test failed: tests/x.test.ts");
  });

  it("ignores a reason on a passing verdict", async () => {
    const cases: EvalCase[] = [{ name: "a", goal: "g", check: () => ({ passed: true, reason: "unused" }) }];
    const summary = await runEvalSet(cases, run, options);
    expect(summary.results[0]!.passed).toBe(true);
    expect(summary.results[0]!.reason).toBe("completed");
  });
});
