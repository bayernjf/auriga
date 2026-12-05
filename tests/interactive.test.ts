import { describe, expect, it } from "vitest";
import { formatReview, interactiveReviewer, type Ask } from "../src/approval/interactive.js";
import type { ImprovementProposal } from "../src/analysis/improvement.js";
import type { EvalDiff } from "../src/eval/runner.js";

function proposal(): ImprovementProposal {
  return {
    id: "p-1",
    kind: "system_prompt",
    summary: "ground the model",
    target: "system_prompt",
    patch: "Never invent tool names.",
    from: { category: "tool_missing", evidence: ["tool not allowed: foo"] },
    createdAt: "2026-12-01T00:00:00Z",
  };
}

function diff(): EvalDiff {
  return {
    baseline: {
      passRate: 0.5,
      totalTurns: 10,
      totalElapsedMs: 100,
      results: [
        { caseName: "a", passed: true, turns: 5, elapsedMs: 50, attempts: 1, timedOut: false },
        { caseName: "b", passed: false, turns: 5, elapsedMs: 50, attempts: 1, timedOut: false },
      ],
    },
    candidate: {
      passRate: 1,
      totalTurns: 6,
      totalElapsedMs: 50,
      results: [
        { caseName: "a", passed: true, turns: 3, elapsedMs: 25, attempts: 1, timedOut: false },
        { caseName: "b", passed: true, turns: 3, elapsedMs: 25, attempts: 1, timedOut: false },
      ],
    },
    passRateDelta: 0.5,
    turnsDelta: -4,
    elapsedMsDelta: -50,
  };
}

describe("formatReview", () => {
  it("surfaces proposal and eval-diff fields for the human reviewer", () => {
    const s = formatReview(proposal(), diff());
    expect(s).toContain("ground the model");
    expect(s).toContain("Never invent tool names.");
    expect(s).toContain("passRateDelta: 0.5");
    expect(s).toContain("Verdict: better");
    expect(s).toContain("(y/n)");
  });
});

describe("interactiveReviewer", () => {
  it("approves on y", async () => {
    const ask: Ask = async (q) => {
      expect(q).toContain("(y/n)");
      return "y";
    };
    const a = await interactiveReviewer(ask, "tester")(proposal(), diff());
    expect(a).toMatchObject({ decision: "approved", reviewer: "tester" });
  });

  it("rejects on n", async () => {
    const a = await interactiveReviewer(async () => "no")(proposal(), diff());
    expect(a.decision).toBe("rejected");
  });

  it("keeps asking until a valid answer arrives", async () => {
    let calls = 0;
    const ask: Ask = async () => {
      calls += 1;
      return calls === 1 ? "maybe" : "yes";
    };
    const a = await interactiveReviewer(ask)(proposal(), diff());
    expect(calls).toBe(2);
    expect(a.decision).toBe("approved");
  });
});
