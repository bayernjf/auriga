import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import type { Approval } from "../src/approval/gate.js";
import { runSelfOptimization, type SelfOptimizationDeps } from "../src/improvement/loop.js";
import type { EvalCase } from "../src/eval/eval-set.js";
import type { RunCase } from "../src/eval/runner.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";
import type { LogEvent } from "../src/log/events.js";

function failure(): ReturnType<typeof classifyFailure> {
  const events: LogEvent[] = [
    { type: "termination", term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" } },
  ];
  return classifyFailure(events);
}

const cases: EvalCase[] = [
  { name: "read", goal: "read", check: (ctx) => ctx.term.reason === "completed" },
  { name: "write", goal: "write", check: (ctx) => ctx.term.reason === "completed" },
];

const failingRun: RunCase = async () => ({
  term: { reason: "max_turns", turns: 5, lastOutput: "" },
  events: [],
  elapsedMs: 10,
});

const passingRun: RunCase = async () => ({
  term: { reason: "completed", turns: 2, lastOutput: "ok" },
  events: [],
  elapsedMs: 10,
});

const approved: Approval = { proposalId: "auto", decision: "approved", reviewer: "owner", decidedAt: "now" };
const rejected: Approval = { proposalId: "auto", decision: "rejected", reviewer: "owner", decidedAt: "now" };

function deps(reviewer: () => Promise<Approval>): SelfOptimizationDeps {
  return {
    runBaseline: failingRun,
    runCandidate: passingRun,
    reviewer,
    budget: { maxRuns: 10, maxTurnsPerRun: 10, maxTotalElapsedMs: 1000 },
  };
}

describe("runSelfOptimization", () => {
  it("runs the full loop and applies an approved improvement", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await runSelfOptimization(failure(), cases, deps(async () => approved), prompt);
    expect(result.proposal.from.category).toBe("tool_missing");
    expect(result.diff.passRateDelta).toBeGreaterThan(0);
    expect(result.judgement.verdict).toBe("better");
    expect(result.approval.decision).toBe("approved");
    expect(result.appliedVersion).toBe(2);
    expect(prompt.current()).toContain("available tool list");
  });

  it("leaves the prompt unchanged when the reviewer rejects", async () => {
    const prompt = new VersionedPrompt("base");
    const result = await runSelfOptimization(failure(), cases, deps(async () => rejected), prompt);
    expect(result.approval.decision).toBe("rejected");
    expect(result.appliedVersion).toBeUndefined();
    expect(prompt.current()).toBe("base");
  });
});
