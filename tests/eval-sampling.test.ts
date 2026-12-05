import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aggregateSamples, estimateNoise, runEvalSet, type EvalResult, type EvalSample, type RunCase } from "../src/eval/runner.js";
import type { EvalCase } from "../src/eval/eval-set.js";
import type { Termination } from "../src/types.js";

/** Workspaces that are really created and removed, so leaks and reuse show up. */
function workspaces(): { make: (name: string) => string; cleanup: (dir: string) => void; made: string[]; removed: string[] } {
  const made: string[] = [];
  const removed: string[] = [];
  return {
    made,
    removed,
    make: () => {
      const dir = mkdtempSync(join(tmpdir(), "auriga-sampling-"));
      made.push(dir);
      return dir;
    },
    cleanup: (dir) => {
      removed.push(dir);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface Step {
  turns?: number;
  elapsedMs?: number;
  /** Defaults to completed, which the cases below count as a pass. */
  reason?: Termination["reason"];
  /** Final output; the retry policy reads it, so a retryable step says "fetch failed". */
  output?: string;
  tokens?: number;
}

/** A run whose behaviour follows a script, one step per call; the last step repeats. */
function scripted(steps: Step[]): { run: RunCase; calls: () => number } {
  let calls = 0;
  const run: RunCase = async () => {
    const s = steps[calls] ?? steps[steps.length - 1]!;
    calls += 1;
    return {
      term: { reason: s.reason ?? "completed", turns: s.turns ?? 1, lastOutput: s.output ?? "ok" },
      events: [],
      elapsedMs: s.elapsedMs ?? 10,
      ...(s.tokens !== undefined ? { usage: { promptTokens: s.tokens - 10, completionTokens: 10, totalTokens: s.tokens } } : {}),
    };
  };
  return { run, calls: () => calls };
}

const passWhenCompleted = (name: string): EvalCase => ({ name, goal: name, check: (ctx) => ctx.term.reason === "completed" });

const sample = (over: Partial<EvalSample> = {}): EvalSample => ({
  passed: true,
  turns: 2,
  elapsedMs: 100,
  attempts: 1,
  timedOut: false,
  ...over,
});

describe("runEvalSet sampling", () => {
  it("runs one sample per case by default and keeps the result shape", async () => {
    const ws = workspaces();
    const s = scripted([{ turns: 3 }]);
    const summary = await runEvalSet([passWhenCompleted("a")], s.run, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });

    expect(s.calls()).toBe(1);
    expect(summary.results[0]).toMatchObject({ caseName: "a", passed: true, turns: 3, attempts: 1 });
    expect(summary.results[0]).not.toHaveProperty("samples");
    expect(summary.results[0]).not.toHaveProperty("passRate");
    expect(summary).toMatchObject({ passRate: 1, totalTurns: 3, totalElapsedMs: 10 });
  });

  it("runs each case `runs` times, every sample in a fresh workspace", async () => {
    const ws = workspaces();
    const s = scripted([{ turns: 2 }]);
    const seen: string[] = [];
    const run: RunCase = async (_goal, workspace) => {
      seen.push(workspace);
      return s.run(_goal, workspace);
    };

    const summary = await runEvalSet([passWhenCompleted("a"), passWhenCompleted("b")], run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 3,
    });

    expect(s.calls()).toBe(6);
    expect(new Set(seen).size).toBe(6); // never the same workspace twice
    expect(ws.removed).toHaveLength(6);
    expect(summary.results.map((r) => r.samples?.length)).toEqual([3, 3]);
  });

  it("aggregates cost as means, and passes only when no sample failed", async () => {
    const ws = workspaces();
    // Case "a": three passes. Case "b": a pass, a failure, a timeout.
    const s = scripted([
      { turns: 3, elapsedMs: 300 },
      { turns: 2, elapsedMs: 200 },
      { turns: 2, elapsedMs: 250 },
      { turns: 2, elapsedMs: 200 },
      { turns: 5, elapsedMs: 400, reason: "error" },
      { turns: 1, elapsedMs: 100, reason: "max_turns" },
    ]);

    const summary = await runEvalSet([passWhenCompleted("a"), passWhenCompleted("b")], s.run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 3,
    });

    const [a, b] = summary.results;
    expect(a).toMatchObject({ passed: true, passRate: 1, turns: 2.3, elapsedMs: 250, attempts: 3, timedOut: false, reason: "completed" });
    // Means keep one decimal: (2 + 5 + 1) / 3.
    expect(b).toMatchObject({ passed: false, passRate: 1 / 3, turns: 2.7, attempts: 3 });
    // The first failed sample explains the failure.
    expect(b?.reason).toBe("error");
    expect(b?.lastOutput).toBe("ok");
    expect(b?.samples?.map((x) => x.passed)).toEqual([true, false, false]);
    // The set's pass rate averages the per-case shares: (1 + 1/3) / 2.
    expect(summary.passRate).toBeCloseTo(2 / 3, 10);
  });

  it("reports the mean token usage only when every sample reported it", async () => {
    const ws = workspaces();
    const reported = scripted([{ tokens: 1000 }, { tokens: 900 }]);
    const summary = await runEvalSet([passWhenCompleted("a")], reported.run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 2,
    });
    expect(summary.results[0]?.usage).toEqual({ promptTokens: 940, completionTokens: 10, totalTokens: 950 });
    expect(summary.totalUsage?.totalTokens).toBe(950);

    const silent = scripted([{ tokens: 1000 }, {}]);
    const blind = await runEvalSet([passWhenCompleted("a")], silent.run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 2,
    });
    expect(blind.results[0]).not.toHaveProperty("usage");
    expect(blind).not.toHaveProperty("totalUsage");
  });

  it("still retries inside a sample and adds the attempts up", async () => {
    const ws = workspaces();
    // Sample 1 succeeds at once; sample 2 hits a network error, then succeeds.
    const s = scripted([
      { turns: 2, elapsedMs: 20 },
      { turns: 1, elapsedMs: 5, reason: "error", output: "fetch failed" },
      { turns: 2, elapsedMs: 30 },
    ]);

    const summary = await runEvalSet([passWhenCompleted("a")], s.run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 2,
      retries: 1,
    });

    expect(s.calls()).toBe(3);
    expect(summary.results[0]).toMatchObject({ passed: true, attempts: 3, turns: 2, elapsedMs: 25 });
    expect(summary.results[0]?.samples?.map((x) => x.attempts)).toEqual([1, 2]);
  });

  it("charges the budget for every sample", async () => {
    const ws = workspaces();
    const s = scripted([{ turns: 1 }]);

    await expect(
      runEvalSet([passWhenCompleted("a"), passWhenCompleted("b")], s.run, {
        makeWorkspace: ws.make,
        cleanupWorkspace: ws.cleanup,
        runs: 2,
        budget: { maxRuns: 3, maxTurnsPerRun: 50, maxTotalElapsedMs: 1_000_000 },
      }),
    ).rejects.toThrow(/run budget exceeded/);
  });

  it("rejects a runs value that is not a positive integer", async () => {
    const ws = workspaces();
    const s = scripted([{ turns: 1 }]);
    for (const runs of [0, -1, 1.5, Number.NaN]) {
      await expect(
        runEvalSet([passWhenCompleted("a")], s.run, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup, runs }),
      ).rejects.toThrow(/positive integer/);
    }
    expect(s.calls()).toBe(0); // it fails before anything is run
  });

  it("reports each sample as it lands, but only when sampling", async () => {
    const ws = workspaces();
    const s = scripted([{ turns: 2 }]);
    const seen: string[] = [];
    const cases = [passWhenCompleted("a"), passWhenCompleted("b")];

    await runEvalSet(cases, s.run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 2,
      onSample: (x) => seen.push(`${x.caseName}#${x.run}/${x.runs}`),
    });
    expect(seen).toEqual(["a#1/2", "a#2/2", "b#1/2", "b#2/2"]);

    seen.length = 0;
    await runEvalSet(cases, s.run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      onSample: (x) => seen.push(`${x.caseName}#${x.run}/${x.runs}`),
    });
    expect(seen).toEqual([]);
  });
});

describe("aggregateSamples", () => {
  it("keeps the samples on the result and flags any timeout", () => {
    const samples = [sample({ turns: 2, elapsedMs: 100 }), sample({ turns: 4, elapsedMs: 300, timedOut: true, passed: false, reason: "timeout" })];
    const result = aggregateSamples("c", samples);
    expect(result).toMatchObject({ caseName: "c", passed: false, passRate: 0.5, turns: 3, elapsedMs: 200, attempts: 2, timedOut: true, reason: "timeout" });
    expect(result.samples).toBe(samples);
  });

  it("treats a case without samples as not passed", () => {
    expect(aggregateSamples("c", [])).toMatchObject({ passed: false, passRate: 0, turns: 0, elapsedMs: 0, attempts: 0 });
  });
});

describe("estimateNoise", () => {
  const withSamples = (name: string, samples: EvalSample[]): EvalResult => aggregateSamples(name, samples);
  const summaryOf = (results: ReturnType<typeof withSamples>[]): Parameters<typeof estimateNoise>[0] => ({
    passRate: 1,
    totalTurns: 0,
    totalElapsedMs: 0,
    results,
  });

  it("is the range of the virtual runs' totals", () => {
    // Virtual runs: (3,2) (2,2) (2,3) → turns 5, 4, 5; time 500, 400, 500; tokens 70, 60, 80.
    const a = withSamples("a", [sample({ turns: 3, elapsedMs: 300, usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50 } }), sample({ turns: 2, elapsedMs: 200, usage: { promptTokens: 30, completionTokens: 10, totalTokens: 40 } }), sample({ turns: 2, elapsedMs: 300, usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50 } })]);
    const b = withSamples("b", [sample({ turns: 2, elapsedMs: 200, usage: { promptTokens: 15, completionTokens: 5, totalTokens: 20 } }), sample({ turns: 2, elapsedMs: 200, usage: { promptTokens: 15, completionTokens: 5, totalTokens: 20 } }), sample({ turns: 3, elapsedMs: 200, usage: { promptTokens: 25, completionTokens: 5, totalTokens: 30 } })]);

    expect(estimateNoise(summaryOf([a, b]))).toEqual({ runs: 3, turns: 1, elapsedMs: 100, tokens: 20 });
  });

  it("leaves tokens out when one sample did not report them", () => {
    const a = withSamples("a", [sample({ usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }), sample({})]);
    expect(estimateNoise(summaryOf([a]))).toEqual({ runs: 2, turns: 0, elapsedMs: 0 });
  });

  it("is undefined unless every case was sampled at least twice", () => {
    expect(estimateNoise(summaryOf([]))).toBeUndefined();
    const single = { caseName: "s", passed: true, turns: 1, elapsedMs: 1, attempts: 1, timedOut: false };
    expect(estimateNoise(summaryOf([single]))).toBeUndefined();
    const sampled = withSamples("m", [sample(), sample()]);
    expect(estimateNoise(summaryOf([single, sampled]))).toBeUndefined();
    expect(estimateNoise(summaryOf([withSamples("one", [sample()]), sampled]))).toBeUndefined();
  });

  it("uses the smallest sample count so every virtual run is complete", () => {
    const two = withSamples("two", [sample({ turns: 1 }), sample({ turns: 3 })]);
    const three = withSamples("three", [sample({ turns: 5 }), sample({ turns: 5 }), sample({ turns: 9 })]);
    // Only the first two virtual runs count: turns 6, 8 → range 2.
    expect(estimateNoise(summaryOf([two, three]))?.turns).toBe(2);
  });
});
