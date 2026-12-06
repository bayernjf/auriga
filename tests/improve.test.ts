import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImprove } from "../src/cli/improve.js";
import type { ProposalGenerator } from "../src/analysis/improvement.js";
import type { Reviewer } from "../src/approval/gate.js";
import type { EvalCase } from "../src/eval/eval-set.js";
import type { RunCase } from "../src/eval/runner.js";
import type { ImprovementBudget } from "../src/improvement/budget.js";
import type { ImprovementPipeline, ImprovementSuiteOptions } from "../src/improvement/pipeline.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";

const cases: EvalCase[] = [
  { name: "read", goal: "read", check: (ctx) => ctx.term.reason === "completed" },
  { name: "write", goal: "write", check: (ctx) => ctx.term.reason === "completed" },
];

const budget: ImprovementBudget = {
  maxRuns: 10,
  maxTurnsPerRun: 10,
  maxTotalElapsedMs: 1000,
};

const propose: ProposalGenerator = {
  generate: async (f) => ({
    id: "p-1",
    kind: "system_prompt",
    summary: "ground tools",
    target: "system_prompt",
    patch: "Never invent tool names.",
    from: { category: f.category, evidence: f.evidence },
    createdAt: "now",
  }),
};

const approved: Reviewer = async () => ({
  proposalId: "auto",
  decision: "approved",
  reviewer: "owner",
  decidedAt: "now",
});

const rejected: Reviewer = async () => ({
  proposalId: "auto",
  decision: "rejected",
  reviewer: "owner",
  decidedAt: "now",
});

// The candidate prompt differs from the baseline, so a run bound to it must be
// observable by the orchestrator; the tests assert that wiring, not the loop.
function makeRun(): (systemPrompt: string) => RunCase {
  return (systemPrompt) => async () => ({
    term: { reason: "completed", turns: 1, lastOutput: systemPrompt },
    events: [],
    elapsedMs: 1,
  });
}

describe("runImprove", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "auriga-improve-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function failedLogPath(): string {
    const path = join(dir, "failed.log");
    writeFileSync(
      path,
      `${JSON.stringify({
        type: "termination",
        term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" },
      })}\n`,
      "utf8",
    );
    return path;
  }

  function successLogPath(): string {
    const path = join(dir, "success.log");
    writeFileSync(
      path,
      `${JSON.stringify({
        type: "termination",
        term: { reason: "completed", turns: 1, lastOutput: "done" },
      })}\n`,
      "utf8",
    );
    return path;
  }

  it("classifies, proposes, evals and applies an approved improvement", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await runImprove({
      logFile: failedLogPath(),
      prompt,
      propose,
      cases,
      makeRun: makeRun(),
      reviewer: approved,
      budget,
    });

    expect(result.failure.failed).toBe(true);
    expect(result.failure.category).toBe("tool_missing");
    expect(result.proposal?.patch).toBe("Never invent tool names.");
    expect(result.diff?.passRateDelta).toBe(0);
    expect(result.judgement?.verdict).toBe("equal");
    expect(result.approved).toBe(true);
    expect(result.appliedVersion).toBe(2);
    expect(prompt.current()).toContain("Never invent tool names.");
    expect(result.promptAfter).toBe(prompt.current());
  });

  it("leaves the prompt unchanged on rejection", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await runImprove({
      logFile: failedLogPath(),
      prompt,
      propose,
      cases,
      makeRun: makeRun(),
      reviewer: rejected,
      budget,
    });

    expect(result.approved).toBe(false);
    expect(result.appliedVersion).toBeUndefined();
    expect(prompt.current()).toBe("base");
    expect(result.promptAfter).toBe("base");
  });

  it("skips proposal and eval for a completed run", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await runImprove({
      logFile: successLogPath(),
      prompt,
      propose,
      cases,
      makeRun: makeRun(),
      reviewer: approved,
      budget,
    });

    expect(result.failure.failed).toBe(false);
    expect(result.failure.reason).toBe("completed");
    expect(result.proposal).toBeUndefined();
    expect(result.diff).toBeUndefined();
    expect(result.judgement).toBeUndefined();
    expect(result.approved).toBe(false);
    expect(result.promptAfter).toBe("base");
  });

  it("forwards the suite options to the pipeline", async () => {
    let received: ImprovementSuiteOptions | undefined;
    const fake: ImprovementPipeline = {
      run: async (input) => {
        received = input.suite;
        return {
          proposal: {
            id: "fake",
            kind: "system_prompt",
            summary: "fake",
            target: "system_prompt",
            patch: "FAKE",
            from: { category: input.failure.category, evidence: input.failure.evidence },
            createdAt: "now",
          },
          diff: {
            baseline: { passRate: 0, totalTurns: 0, totalElapsedMs: 0, results: [] },
            candidate: { passRate: 0, totalTurns: 0, totalElapsedMs: 0, results: [] },
            passRateDelta: 0,
            turnsDelta: 0,
            elapsedMsDelta: 0,
          },
          judgement: {
            verdict: "equal",
            reasons: ["no change"],
            passRateDelta: 0,
            turnsDelta: 0,
            elapsedMsDelta: 0,
            costRegressed: false,
          },
          approval: { proposalId: "fake", decision: "rejected", reviewer: "owner", decidedAt: "now" },
        };
      },
    };

    await runImprove({
      logFile: failedLogPath(),
      prompt: new VersionedPrompt("base"),
      propose,
      cases,
      makeRun: makeRun(),
      reviewer: approved,
      budget,
      pipeline: fake,
      suite: { runs: 2, caseTimeoutMs: 5000 },
    });

    expect(received).toEqual({ runs: 2, caseTimeoutMs: 5000 });
  });
});
