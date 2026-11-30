import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import { ModelProposalGenerator, parseProposalJson } from "../src/analysis/model-proposal.js";
import type { ProposalGenerator } from "../src/analysis/improvement.js";
import type { Approval } from "../src/approval/gate.js";
import { runSelfOptimization, type SelfOptimizationDeps } from "../src/improvement/loop.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";
import type { EvalCase } from "../src/eval/eval-set.js";
import type { RunCase } from "../src/eval/runner.js";
import type { LogEvent } from "../src/log/events.js";
import type { ModelAdapter } from "../src/model/adapter.js";

function failure(): ReturnType<typeof classifyFailure> {
  const events: LogEvent[] = [
    { type: "termination", term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" } },
  ];
  return classifyFailure(events);
}

function modelReturning(content: string): ModelAdapter {
  return { generate: async () => ({ role: "assistant", content }) };
}

describe("parseProposalJson", () => {
  it("parses a clean JSON object", () => {
    expect(parseProposalJson('{"summary":"s","patch":"p"}')).toEqual({ summary: "s", patch: "p" });
  });

  it("parses JSON inside a markdown fence", () => {
    expect(parseProposalJson('```json\n{"summary":"s","patch":"p"}\n```')).toEqual({ summary: "s", patch: "p" });
  });

  it("rejects non-JSON and malformed shapes", () => {
    expect(parseProposalJson("no idea")).toBeUndefined();
    expect(parseProposalJson('{"summary":1,"patch":"p"}')).toBeUndefined();
    expect(parseProposalJson('{"summary":"","patch":"p"}')).toBeUndefined();
    expect(parseProposalJson('{"summary":"s"}')).toBeUndefined();
  });
});

describe("ModelProposalGenerator", () => {
  it("turns a JSON model reply into a proposal", async () => {
    const gen = new ModelProposalGenerator(
      modelReturning('{"summary":"ground tools","patch":"use only available tools"}'),
    );
    const p = await gen.generate(failure());
    expect(p).toMatchObject({
      kind: "system_prompt",
      summary: "ground tools",
      patch: "use only available tools",
      target: "system_prompt",
      from: { category: "tool_missing" },
    });
  });

  it("falls back to the template when the model reply is unparseable", async () => {
    const gen = new ModelProposalGenerator(modelReturning("sorry, no idea"));
    const p = await gen.generate(failure());
    expect(p.kind).toBe("system_prompt");
    expect(p.patch).toContain("available tool list");
  });
});

describe("runSelfOptimization with an injected generator", () => {
  it("uses the injected proposal generator", async () => {
    const cases: EvalCase[] = [{ name: "a", goal: "g", check: () => true }];
    const run: RunCase = async () => ({ term: { reason: "completed", turns: 1, lastOutput: "" }, events: [], elapsedMs: 1 });
    const reviewer = async (): Promise<Approval> => ({
      proposalId: "auto",
      decision: "approved",
      reviewer: "owner",
      decidedAt: "now",
    });
    const propose: ProposalGenerator = {
      generate: async (f) => ({
        id: "custom",
        kind: "system_prompt",
        summary: "custom summary",
        target: "system_prompt",
        patch: "custom patch",
        from: { category: f.category, evidence: f.evidence },
        createdAt: "now",
      }),
    };
    const deps: SelfOptimizationDeps = {
      runBaseline: run,
      runCandidate: run,
      reviewer,
      budget: { maxRuns: 10, maxTurnsPerRun: 10, maxTotalElapsedMs: 1000 },
      propose,
    };

    const result = await runSelfOptimization(failure(), cases, deps, new VersionedPrompt("base"));
    expect(result.proposal.summary).toBe("custom summary");
    expect(result.proposal.patch).toBe("custom patch");
  });
});
