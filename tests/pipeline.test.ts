import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import type { ProposalGenerator } from "../src/analysis/improvement.js";
import type { Approval, Reviewer } from "../src/approval/gate.js";
import type { EvalCase } from "../src/eval/eval-set.js";
import type { RunCase } from "../src/eval/runner.js";
import type { ImprovementBudget } from "../src/improvement/budget.js";
import { DefaultImprovementPipeline, type ImprovementPipeline } from "../src/improvement/pipeline.js";
import { VersionedPipeline } from "../src/improvement/versioned-pipeline.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";
import type { LogEvent } from "../src/log/events.js";
import { runImprove } from "../src/cli/improve.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function failure() {
  const events: LogEvent[] = [
    { type: "termination", term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" } },
  ];
  return classifyFailure(events);
}

const cases: EvalCase[] = [
  { name: "read", goal: "read", check: (ctx) => ctx.term.reason === "completed" },
  { name: "write", goal: "write", check: (ctx) => ctx.term.reason === "completed" },
];

const budget: ImprovementBudget = { maxRuns: 10, maxTurnsPerRun: 10, maxTotalElapsedMs: 1000 };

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

function makeRun(): (systemPrompt: string) => RunCase {
  return (systemPrompt) => async () => ({
    term: { reason: "completed", turns: 1, lastOutput: systemPrompt },
    events: [],
    elapsedMs: 1,
  });
}

describe("DefaultImprovementPipeline", () => {
  it("runs the six-step flow and applies an approved improvement", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await new DefaultImprovementPipeline().run({
      failure: failure(),
      cases,
      propose,
      makeRun: makeRun(),
      reviewer: approved,
      budget,
      prompt,
    });
    expect(result.proposal.patch).toBe("Never invent tool names.");
    expect(result.approval.decision).toBe("approved");
    expect(result.appliedVersion).toBe(2);
    expect(prompt.current()).toContain("Never invent tool names.");
  });

  it("leaves the prompt unchanged when rejected", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await new DefaultImprovementPipeline().run({
      failure: failure(),
      cases,
      propose,
      makeRun: makeRun(),
      reviewer: rejected,
      budget,
      prompt,
    });
    expect(result.approval.decision).toBe("rejected");
    expect(result.appliedVersion).toBeUndefined();
    expect(prompt.current()).toBe("base");
  });

  it("skips A/B eval for pipeline proposals and applies the selection", async () => {
    const prompt = new VersionedPrompt("base");
    const pipelineSelection = new VersionedPipeline();
    const pipelineProposal: ProposalGenerator = {
      generate: async (f) => ({
        id: "p-flow",
        kind: "pipeline",
        summary: "switch flow",
        target: "pipeline",
        patch: "pipeline ./flows/next.mjs",
        pipelineModule: "./flows/next.mjs",
        from: { category: f.category, evidence: f.evidence },
        createdAt: "now",
      }),
    };
    const result = await new DefaultImprovementPipeline().run({
      failure: failure(),
      cases,
      propose: pipelineProposal,
      makeRun: () => {
        throw new Error("pipeline proposals must not run A/B eval");
      },
      reviewer: approved,
      budget,
      prompt,
      pipelineSelection,
    });
    expect(result.diff.passRateDelta).toBe(0);
    expect(result.approval.decision).toBe("approved");
    expect(result.appliedVersion).toBe(2);
    expect(pipelineSelection.current()).toBe("./flows/next.mjs");
    expect(prompt.current()).toBe("base");
  });

  it("runs both A/B sides under the same suite options", async () => {
    const prompt = new VersionedPrompt("base");
    const seen: string[] = [];
    const counting = (systemPrompt: string): RunCase => async () => {
      seen.push(systemPrompt);
      return { term: { reason: "completed", turns: 1, lastOutput: systemPrompt }, events: [], elapsedMs: 1 };
    };

    const result = await new DefaultImprovementPipeline().run({
      failure: failure(),
      cases,
      propose,
      makeRun: counting,
      reviewer: rejected,
      budget,
      prompt,
      suite: { runs: 3 },
    });

    // 2 cases x 3 samples on each side: sampling reaches the baseline too, or
    // the noise band would be measured from one side only.
    expect(seen.filter((p) => p === "base")).toHaveLength(6);
    expect(seen.filter((p) => p.includes("Never invent tool names."))).toHaveLength(6);
    expect(result.diff.baseline.results.every((r) => r.samples?.length === 3)).toBe(true);
    expect(result.diff.candidate.results.every((r) => r.samples?.length === 3)).toBe(true);
  });
});

describe("runImprove with an injected pipeline", () => {
  it("delegates to the injected pipeline instead of the default flow", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-pipeline-"));
    try {
      const logFile = join(dir, "failed.log");
      writeFileSync(
        logFile,
        `${JSON.stringify({
          type: "termination",
          term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" },
        })}\n`,
        "utf8",
      );

      let receivedPrompt = "";
      const fake: ImprovementPipeline = {
        run: async (input) => {
          receivedPrompt = input.prompt.current();
          const approval: Approval = { proposalId: "auto", decision: "approved", reviewer: "owner", decidedAt: "now" };
          return {
            proposal: {
              id: "fake",
              kind: "system_prompt",
              summary: "fake-proposal",
              target: "system_prompt",
              patch: "FAKE",
              from: { category: input.failure.category, evidence: input.failure.evidence },
              createdAt: "now",
            },
            diff: {
              baseline: { passRate: 0, totalTurns: 0, totalElapsedMs: 0, results: [] },
              candidate: { passRate: 1, totalTurns: 0, totalElapsedMs: 0, results: [] },
              passRateDelta: 1,
              turnsDelta: 0,
              elapsedMsDelta: 0,
            },
            judgement: {
              verdict: "better",
              reasons: ["pass rate up by 1 with no cost regression"],
              passRateDelta: 1,
              turnsDelta: 0,
              elapsedMsDelta: 0,
              costRegressed: false,
            },
            approval,
            appliedVersion: 7,
          };
        },
      };

      const prompt = new VersionedPrompt("base");
      const result = await runImprove({
        logFile,
        prompt,
        propose,
        cases,
        makeRun: makeRun(),
        reviewer: approved,
        budget,
        pipeline: fake,
      });

      expect(receivedPrompt).toBe("base");
      expect(result.proposal?.summary).toBe("fake-proposal");
      expect(result.appliedVersion).toBe(7);
      // The fake pipeline never applied anything; the prompt is untouched.
      expect(prompt.current()).toBe("base");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
