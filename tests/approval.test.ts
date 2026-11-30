import { describe, expect, it } from "vitest";
import type { ImprovementProposal } from "../src/analysis/improvement.js";
import { reviewAndApply, type Approval, type Reviewer } from "../src/approval/gate.js";
import type { EvalDiff } from "../src/eval/runner.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";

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
    const outcome = await reviewAndApply(proposal(), diff(), approve, prompt, new Date("2026-12-01T01:00:00Z"));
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
