import { describe, expect, it } from "vitest";
import type { ImprovementProposal } from "../src/analysis/improvement.js";
import { reviewAndApply, type Approval, type Reviewer } from "../src/approval/gate.js";
import type { EvalDiff } from "../src/eval/runner.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";
import { VersionedPipeline } from "../src/improvement/versioned-pipeline.js";
import { VersionedStrategy } from "../src/improvement/versioned-strategy.js";
import { DEFAULT_IMPROVEMENT_STRATEGY } from "../src/improvement/strategy.js";

function proposal(): ImprovementProposal {
  return {
    id: "p-1",
    kind: "system_prompt",
    summary: "ground the model",
    target: "system_prompt",
    patch: "Never invent tool names.",
    from: { category: "tool_missing", evidence: ["tool not allowed"] },
    createdAt: "2026-12-01T00:00:00Z",
  };
}

function strategyProposal(): ImprovementProposal {
  return {
    id: "p-strategy",
    kind: "strategy",
    summary: "change the default directive",
    target: "strategy",
    patch: "",
    strategy: {
      name: "next",
      directives: { tool_missing: { summary: "ground", patch: "Always confirm tool existence." } },
    },
    from: { category: "tool_missing", evidence: ["repeated tool_missing"] },
    createdAt: "2026-12-01T00:00:00Z",
  };
}

function diff(): EvalDiff {
  return {
    baseline: { passRate: 0.5, totalTurns: 10, totalElapsedMs: 100, results: [] },
    candidate: { passRate: 1, totalTurns: 6, totalElapsedMs: 50, results: [] },
    passRateDelta: 0.5,
    turnsDelta: -4,
    elapsedMsDelta: -50,
  };
}

const approve: Reviewer = async () => ({
  proposalId: "p-1",
  decision: "approved",
  reviewer: "owner",
  decidedAt: "2026-12-01T01:00:00Z",
});

const reject: Reviewer = async () => ({
  proposalId: "p-1",
  decision: "rejected",
  reviewer: "owner",
  decidedAt: "2026-12-01T01:00:00Z",
});

describe("reviewAndApply", () => {
  it("applies an approved proposal to the versioned prompt", async () => {
    const prompt = new VersionedPrompt("base");
    const outcome = await reviewAndApply(proposal(), diff(), approve, prompt, undefined, undefined, new Date("2026-12-01T01:00:00Z"));
    expect(outcome.approval.decision).toBe("approved");
    expect(outcome.appliedVersion).toBe(2);
    expect(prompt.current()).toContain("Never invent tool names.");
    expect(prompt.history()[1]).toMatchObject({ proposalId: "p-1", version: 2 });
  });

  it("leaves the prompt untouched on rejection", async () => {
    const prompt = new VersionedPrompt("base");
    const outcome = await reviewAndApply(proposal(), diff(), reject, prompt);
    expect(outcome.approval.decision).toBe("rejected");
    expect(outcome.appliedVersion).toBeUndefined();
    expect(prompt.current()).toBe("base");
    expect(prompt.history()).toHaveLength(1);
  });

  it("passes the proposal and diff to the reviewer", async () => {
    let seen: { proposal: ImprovementProposal; diff: EvalDiff } | undefined;
    const reviewer: Reviewer = async (p, d) => {
      seen = { proposal: p, diff: d };
      const approval: Approval = { proposalId: p.id, decision: "approved", reviewer: "owner", decidedAt: "now" };
      return approval;
    };
    await reviewAndApply(proposal(), diff(), reviewer, new VersionedPrompt("base"));
    expect(seen?.proposal.id).toBe("p-1");
    expect(seen?.diff.passRateDelta).toBeCloseTo(0.5);
  });
});

describe("reviewAndApply strategy kind", () => {
  it("applies an approved strategy proposal to the versioned strategy", async () => {
    const prompt = new VersionedPrompt("base");
    const strategy = new VersionedStrategy(DEFAULT_IMPROVEMENT_STRATEGY);
    const outcome = await reviewAndApply(strategyProposal(), diff(), approve, prompt, strategy);
    expect(outcome.approval.decision).toBe("approved");
    expect(outcome.appliedVersion).toBe(2);
    expect(strategy.current().name).toBe("next");
    expect(strategy.history()).toHaveLength(2);
    expect(prompt.current()).toBe("base");
  });

  it("throws when a strategy proposal is missing the new strategy", async () => {
    const p: ImprovementProposal = {
      id: "p-strategy",
      kind: "strategy",
      summary: "change strategy",
      target: "strategy",
      patch: "",
      from: { category: "tool_missing", evidence: [] },
      createdAt: "now",
    };
    const strategy = new VersionedStrategy(DEFAULT_IMPROVEMENT_STRATEGY);
    await expect(
      reviewAndApply(p, diff(), approve, new VersionedPrompt("base"), strategy),
    ).rejects.toThrow(/missing the new strategy/);
  });

  it("throws when no versioned strategy is supplied", async () => {
    await expect(
      reviewAndApply(strategyProposal(), diff(), approve, new VersionedPrompt("base")),
    ).rejects.toThrow(/versioned strategy/);
  });

  it("leaves the strategy untouched on rejection", async () => {
    const strategy = new VersionedStrategy(DEFAULT_IMPROVEMENT_STRATEGY);
    const outcome = await reviewAndApply(strategyProposal(), diff(), reject, new VersionedPrompt("base"), strategy);
    expect(outcome.approval.decision).toBe("rejected");
    expect(outcome.appliedVersion).toBeUndefined();
    expect(strategy.history()).toHaveLength(1);
    expect(strategy.current().name).toBe("default");
  });
});

function pipelineProposal(): ImprovementProposal {
  return {
    id: "p-pipeline",
    kind: "pipeline",
    summary: "switch to the experimental flow",
    target: "pipeline",
    patch: "pipeline ./flows/experimental.mjs",
    pipelineModule: "./flows/experimental.mjs",
    from: { category: "tool_missing", evidence: ["flow too rigid"] },
    createdAt: "2026-12-01T00:00:00Z",
  };
}

describe("reviewAndApply pipeline kind", () => {
  it("applies an approved pipeline proposal to the versioned selection", async () => {
    const prompt = new VersionedPrompt("base");
    const pipeline = new VersionedPipeline();
    const outcome = await reviewAndApply(pipelineProposal(), diff(), approve, prompt, undefined, pipeline);
    expect(outcome.approval.decision).toBe("approved");
    expect(outcome.appliedVersion).toBe(2);
    expect(pipeline.current()).toBe("./flows/experimental.mjs");
    expect(pipeline.history()[1]).toMatchObject({ proposalId: "p-pipeline", version: 2 });
    expect(prompt.current()).toBe("base");
  });

  it("throws when a pipeline proposal is missing the module path", async () => {
    const { pipelineModule: _omitted, ...p } = pipelineProposal();
    await expect(
      reviewAndApply(p, diff(), approve, new VersionedPrompt("base"), undefined, new VersionedPipeline()),
    ).rejects.toThrow(/missing the pipeline module path/);
  });

  it("throws when no versioned pipeline selection is supplied", async () => {
    await expect(
      reviewAndApply(pipelineProposal(), diff(), approve, new VersionedPrompt("base")),
    ).rejects.toThrow(/versioned pipeline selection/);
  });

  it("leaves the selection untouched on rejection", async () => {
    const pipeline = new VersionedPipeline("./flows/current.mjs");
    const outcome = await reviewAndApply(pipelineProposal(), diff(), reject, new VersionedPrompt("base"), undefined, pipeline);
    expect(outcome.approval.decision).toBe("rejected");
    expect(outcome.appliedVersion).toBeUndefined();
    expect(pipeline.history()).toHaveLength(1);
    expect(pipeline.current()).toBe("./flows/current.mjs");
  });
});
