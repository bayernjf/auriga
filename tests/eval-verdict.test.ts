import { describe, expect, it } from "vitest";
import { compareEval, type EvalDiff, type EvalSummary } from "../src/eval/runner.js";
import { DEFAULT_COST_POLICY, formatJudgement, judgeEvalDiff } from "../src/eval/verdict.js";

function summary(passRate: number, totalTurns: number, totalElapsedMs: number): EvalSummary {
  return { passRate, totalTurns, totalElapsedMs, results: [] };
}

function diff(b: EvalSummary, c: EvalSummary): EvalDiff {
  return {
    baseline: b,
    candidate: c,
    passRateDelta: c.passRate - b.passRate,
    turnsDelta: c.totalTurns - b.totalTurns,
    elapsedMsDelta: c.totalElapsedMs - b.totalElapsedMs,
  };
}

/** A diff with at least one recorded run on each side. */
function compared(b: EvalSummary, c: EvalSummary): EvalDiff {
  const d = diff(b, c);
  const withRuns = (s: EvalSummary): EvalSummary => ({
    ...s,
    results: [
      { caseName: "only", passed: s.passRate === 1, turns: s.totalTurns, elapsedMs: s.totalElapsedMs, attempts: 1, timedOut: false },
    ],
  });
  return { ...d, baseline: withRuns(b), candidate: withRuns(c) };
}

describe("judgeEvalDiff", () => {
  it("calls a pass-rate gain with no cost regression better", () => {
    const j = judgeEvalDiff(compared(summary(0.5, 10, 1000), summary(1, 8, 900)));
    expect(j.verdict).toBe("better");
    expect(j.costRegressed).toBe(false);
  });

  it("calls a pass-rate gain bought with a big cost increase mixed", () => {
    const j = judgeEvalDiff(compared(summary(0.5, 10, 1000), summary(1, 30, 5000)));
    expect(j.verdict).toBe("mixed");
    expect(j.costRegressed).toBe(true);
    expect(j.reasons.join(" ")).toContain("turns +20");
  });

  it("breaks a pass-rate tie on cost: cheaper is better", () => {
    const j = judgeEvalDiff(compared(summary(1, 10, 1000), summary(1, 6, 800)));
    expect(j.verdict).toBe("better");
    expect(j.reasons[0]).toContain("lower cost");
  });

  it("rejects a candidate that passes the same but costs more", () => {
    const j = judgeEvalDiff(compared(summary(1, 10, 1000), summary(1, 14, 1500)));
    expect(j.verdict).toBe("worse");
    expect(j.costRegressed).toBe(true);
  });

  it("treats a cost increase inside the tolerance as noise", () => {
    const j = judgeEvalDiff(compared(summary(1, 100, 10_000), summary(1, 105, 10_500)));
    expect(j.costRegressed).toBe(false);
    expect(j.verdict).toBe("equal");
  });

  it("honours a custom tolerance", () => {
    const d = compared(summary(1, 100, 10_000), summary(1, 105, 10_500));
    expect(judgeEvalDiff(d, { maxTurnsRegression: 0.01, maxElapsedRegression: 0.01 }).verdict).toBe("worse");
  });

  it("keeps pass rate authoritative even when the candidate is cheaper", () => {
    const j = judgeEvalDiff(compared(summary(1, 10, 1000), summary(0.5, 4, 400)));
    expect(j.verdict).toBe("worse");
    expect(j.reasons.join(" ")).toContain("cheaper");
  });

  it("reports equal when nothing moved", () => {
    const j = judgeEvalDiff(compared(summary(1, 10, 1000), summary(1, 10, 1000)));
    expect(j.verdict).toBe("equal");
    expect(j.costRegressed).toBe(false);
  });

  it("treats any cost increase from a zero baseline as a regression", () => {
    const j = judgeEvalDiff(compared(summary(1, 0, 0), summary(1, 1, 10)));
    expect(j.costRegressed).toBe(true);
    expect(j.verdict).toBe("worse");
  });

  it("returns equal with a reason when there are no runs to compare", () => {
    const j = judgeEvalDiff(diff(summary(0, 0, 0), summary(0, 0, 0)));
    expect(j.verdict).toBe("equal");
    expect(j.reasons[0]).toContain("no eval runs");
  });

  it("exposes the deltas it judged on", () => {
    const j = judgeEvalDiff(compared(summary(0.5, 10, 1000), summary(1, 8, 900)));
    expect(j).toMatchObject({ passRateDelta: 0.5, turnsDelta: -2, elapsedMsDelta: -100 });
  });

  it("defaults to a 10% tolerance", () => {
    expect(DEFAULT_COST_POLICY).toEqual({ maxTurnsRegression: 0.1, maxElapsedRegression: 0.1, maxTokensRegression: 0.1 });
  });
});

describe("formatJudgement", () => {
  it("renders the verdict and its reasons", () => {
    const s = formatJudgement(judgeEvalDiff(compared(summary(1, 10, 1000), summary(1, 6, 800))));
    expect(s).toContain("Verdict: better");
    expect(s).toContain("lower cost");
  });
});

describe("token cost in the A/B verdict", () => {
  const withUsage = (totalTokens: number, turns: number, passRate: number) => ({
    passRate,
    totalTurns: turns,
    totalElapsedMs: 1000,
    totalUsage: { promptTokens: totalTokens, completionTokens: 0, totalTokens },
    results: [{ caseName: "only", passed: passRate === 1, turns, elapsedMs: 1000, attempts: 1, timedOut: false }],
  });

  it("reports a token delta when both sides reported usage", () => {
    const diff = compareEval(withUsage(1000, 10, 1), withUsage(1200, 10, 1));
    expect(diff.tokensDelta).toBe(200);
    const j = judgeEvalDiff(diff);
    expect(j.tokensDelta).toBe(200);
    expect(j.costRegressed).toBe(true);
    expect(j.verdict).toBe("worse");
    expect(j.reasons.join(" ")).toContain("tokens +200");
  });

  it("treats a token increase inside the tolerance as noise", () => {
    const j = judgeEvalDiff(compareEval(withUsage(1000, 10, 1), withUsage(1050, 10, 1)));
    expect(j.costRegressed).toBe(false);
    expect(j.verdict).toBe("equal");
  });

  it("ignores tokens when a side did not report usage", () => {
    const { totalUsage: _dropped, ...noUsage } = withUsage(1000, 10, 1);
    const diff = compareEval(noUsage, withUsage(5000, 10, 1));
    expect(diff.tokensDelta).toBeUndefined();
    expect(judgeEvalDiff(diff).costRegressed).toBe(false);
  });
});
