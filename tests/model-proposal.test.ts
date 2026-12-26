import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import {
  ModelProposalGenerator,
  ModelStrategyProposalGenerator,
  parseProposalJson,
  parseStrategyProposalJson,
} from "../src/analysis/model-proposal.js";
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

describe("parseStrategyProposalJson", () => {
  it("parses a full strategy proposal and validates directives", () => {
    const text = JSON.stringify({
      summary: "tighten tool grounding",
      strategy: {
        name: "v2",
        directives: {
          tool_missing: { summary: "tool grounding", patch: "Use only listed tools." },
        },
      },
    });
    expect(parseStrategyProposalJson(`\`\`\`json\n${text}\n\`\`\``)).toEqual({
      summary: "tighten tool grounding",
      strategy: {
        name: "v2",
        directives: { tool_missing: { summary: "tool grounding", patch: "Use only listed tools." } },
      },
    });
  });

  it("rejects bad JSON, unknown categories and empty directives", () => {
    expect(parseStrategyProposalJson("no idea")).toBeUndefined();
    expect(parseStrategyProposalJson('{"summary":"s","strategy":{"name":"v2","directives":{"nope":{"summary":"s","patch":"p"}}}}')).toBeUndefined();
    expect(parseStrategyProposalJson('{"summary":"s","strategy":{"name":"v2","directives":{}}}')).toBeUndefined();
    expect(parseStrategyProposalJson('{"summary":"s"}')).toBeUndefined();
  });
});

describe("ModelStrategyProposalGenerator", () => {
  it("turns a model strategy reply into a strategy proposal", async () => {
    const reply = JSON.stringify({
      summary: "teach tool grounding",
      strategy: {
        name: "model-v2",
        directives: { tool_missing: { summary: "ground tools", patch: "Check the tool list first." } },
      },
    });
    const gen = new ModelStrategyProposalGenerator(modelReturning(reply));
    const p = await gen.generate(failure());
    expect(p).toMatchObject({
      kind: "strategy",
      summary: "teach tool grounding",
      target: "strategy",
      strategy: {
        name: "model-v2",
        directives: { tool_missing: { summary: "ground tools", patch: "Check the tool list first." } },
      },
      from: { category: "tool_missing" },
    });
  });

  it("falls back to the current strategy when the model reply is unusable", async () => {
    const current = { name: "current", directives: { unknown: { summary: "s", patch: "p" } } };
    const gen = new ModelStrategyProposalGenerator(modelReturning("sorry, no idea"), current);
    const p = await gen.generate(failure());
    expect(p.kind).toBe("strategy");
    expect(p.strategy).toEqual(current);
    expect(p.summary).toContain("keep the current strategy");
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
