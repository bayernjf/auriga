import { describe, expect, it } from "vitest";
import { aggregateSamples, compareEval, type EvalDiff, type EvalSample, type EvalSummary } from "../src/eval/runner.js";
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

describe("run-to-run noise", () => {
  /** A sampled set of one case: the given turns, times and tokens are its samples. */
  function sampled(turns: number[], elapsedMs: number[], tokens?: number[], passRate = 1): EvalSummary {
    const samples: EvalSample[] = turns.map((t, i) => ({
      passed: i < Math.round(passRate * turns.length),
      turns: t,
      elapsedMs: elapsedMs[i]!,
      attempts: 1,
      timedOut: false,
      ...(tokens !== undefined
        ? { usage: { promptTokens: tokens[i]! - 1, completionTokens: 1, totalTokens: tokens[i]! } }
        : {}),
    }));
    const result = aggregateSamples("only", samples);
    const usage = result.usage;
    return {
      passRate,
      totalTurns: result.turns,
      totalElapsedMs: result.elapsedMs,
      ...(usage !== undefined ? { totalUsage: usage } : {}),
      results: [result],
    };
  }
  const judge = (b: EvalSummary, c: EvalSummary): ReturnType<typeof judgeEvalDiff> => judgeEvalDiff(compareEval(b, c));

  it("does not call a cost move within the noise an improvement", () => {
    // The AU-50 observation: same code, one run looks far cheaper than the other.
    const base = sampled([3, 2, 3], [9000, 6000, 8000]);
    const same = sampled([2, 2, 2], [6000, 5500, 5800]);

    const j = judge(base, same);

    expect(j.verdict).toBe("equal");
    expect(j.reasons.join(" ")).toContain("within run-to-run noise");
    expect(j.noise).toEqual({ runs: 3, turns: 1, elapsedMs: 3000 });
  });

  it("would still call those same means better on one sample each", () => {
    // Without samples there is no noise to measure, so the tolerance alone decides.
    const single = (turns: number, elapsedMs: number): EvalSummary => ({
      passRate: 1,
      totalTurns: turns,
      totalElapsedMs: elapsedMs,
      results: [{ caseName: "only", passed: true, turns, elapsedMs, attempts: 1, timedOut: false }],
    });
    expect(judge(single(2.7, 7667), single(2, 5767)).verdict).toBe("better");
  });

  it("does not call a cost move within the noise a regression", () => {
    // +1.3 turns on 12 is past the 10% tolerance, but identical runs swing by 4.
    const j = judge(sampled([10, 14, 12], [1000, 1000, 1000]), sampled([14, 13, 13], [1000, 1000, 1000]));

    expect(j.verdict).toBe("equal");
    expect(j.costRegressed).toBe(false);
  });

  it("still counts a move that exceeds the noise", () => {
    const base = sampled([10, 11, 10], [1000, 1000, 1000]);

    const costlier = judge(base, sampled([13, 13, 13], [1000, 1000, 1000]));
    expect(costlier.verdict).toBe("worse");
    expect(costlier.costRegressed).toBe(true);

    const cheaper = judge(base, sampled([8, 8, 8], [1000, 1000, 1000]));
    expect(cheaper.verdict).toBe("better");
  });

  it("keeps tokens out of a verdict when their move is within the noise", () => {
    // +107 tokens on 933 is past the 10% tolerance; the baseline alone swings by 200.
    const j = judge(sampled([2, 2, 2], [1000, 1000, 1000], [1000, 800, 1000]), sampled([2, 2, 2], [1000, 1000, 1000], [1040, 1040, 1040]));

    expect(j.tokensDelta).toBe(107);
    expect(j.verdict).toBe("equal");
    expect(j.costRegressed).toBe(false);
    expect(j.noise?.tokens).toBe(200);
  });

  it("prints a turn delta as a number, not a float tail", () => {
    const j = judge(sampled([10, 11, 10], [1000, 1000, 1000]), sampled([13, 13, 13], [1000, 1000, 1000]));
    expect(j.turnsDelta).toBe(2.7);
    expect(j.reasons.join(" ")).toContain("turns +2.7 on 10.3");
  });

  it("uses the wider of the two sides' spread", () => {
    const j = judge(sampled([5, 5, 5], [1000, 1000, 1000]), sampled([4, 7, 5], [1000, 1000, 1000]));
    expect(j.noise?.turns).toBe(3);
    expect(j.verdict).toBe("equal");
  });

  it("falls back to the tolerance when a side was not sampled", () => {
    const single: EvalSummary = {
      passRate: 1,
      totalTurns: 14,
      totalElapsedMs: 1000,
      results: [{ caseName: "only", passed: true, turns: 14, elapsedMs: 1000, attempts: 1, timedOut: false }],
    };

    const j = judge(sampled([10, 10, 10], [1000, 1000, 1000]), single);

    expect(j.verdict).toBe("worse");
    expect(j.noise).toBeUndefined();
  });

  it("says that a sampled pass-rate move is a count over few samples", () => {
    const j = judge(sampled([2, 2, 2], [1000, 1000, 1000], undefined, 2 / 3), sampled([2, 2, 2], [1000, 1000, 1000]));

    expect(j.verdict).toBe("better");
    expect(j.passRateDelta).toBeCloseTo(1 / 3, 10);
    expect(j.reasons.join(" ")).toContain("read it as a count, not a rate");
  });
});
