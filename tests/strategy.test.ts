import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import { proposePromptImprovement, TemplateProposalGenerator } from "../src/analysis/improvement.js";
import { ModelProposalGenerator } from "../src/analysis/model-proposal.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message } from "../src/types.js";
import {
  DEFAULT_IMPROVEMENT_STRATEGY,
  strategyFromJson,
  strategyToJson,
  type ImprovementStrategy,
} from "../src/improvement/strategy.js";
import type { LogEvent } from "../src/log/events.js";

const toolMissingEvents: LogEvent[] = [
  { type: "termination", term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" } },
];

const customStrategy: ImprovementStrategy = {
  name: "custom",
  directives: {
    tool_missing: { summary: "custom directive", patch: "CUSTOM PATCH for tool_missing" },
  },
};

describe("ImprovementStrategy", () => {
  it("the default strategy keeps the original directive behaviour", () => {
    const p = proposePromptImprovement(classifyFailure(toolMissingEvents));
    expect(p.patch).toContain("available tool list");
  });

  it("an injected strategy changes the proposal (L4: strategy is swappable)", async () => {
    const gen = new TemplateProposalGenerator(customStrategy);
    const p = await gen.generate(classifyFailure(toolMissingEvents));
    expect(p.summary).toBe("custom directive");
    expect(p.patch).toBe("CUSTOM PATCH for tool_missing");
  });

  it("falls back to the unknown directive for an uncovered category", async () => {
    const gen = new TemplateProposalGenerator({ name: "only-unknown", directives: { unknown: { summary: "u", patch: "U" } } });
    const p = await gen.generate(classifyFailure(toolMissingEvents));
    expect(p.patch).toBe("U");
  });
});

describe("strategy serialisation", () => {
  it("round-trips through JSON", () => {
    const json = strategyToJson(customStrategy);
    const back = strategyFromJson(json);
    expect(back.name).toBe("custom");
    expect(back.directives.tool_missing?.patch).toBe("CUSTOM PATCH for tool_missing");
  });

  it("round-trips the default strategy", () => {
    const back = strategyFromJson(strategyToJson(DEFAULT_IMPROVEMENT_STRATEGY));
    expect(back.directives.model_capability?.patch).toBe(DEFAULT_IMPROVEMENT_STRATEGY.directives.model_capability?.patch);
  });

  it("rejects non-JSON input", () => {
    expect(() => strategyFromJson("{ nope")).toThrow(/not valid JSON/);
  });

  it("rejects a missing name", () => {
    expect(() => strategyFromJson('{"directives":{}}')).toThrow(/\.name/);
  });

  it("rejects an unknown failure category", () => {
    expect(() => strategyFromJson('{"name":"x","directives":{"bogus":{"summary":"s","patch":"p"}}}')).toThrow(
      /unknown failure category/,
    );
  });

  it("rejects a directive missing its fields", () => {
    expect(() => strategyFromJson('{"name":"x","directives":{"success":{"summary":"s"}}}')).toThrow(/\.patch/);
  });
});

describe("ModelProposalGenerator strategy fallback", () => {
  const broken: ModelAdapter = {
    async generate(_messages: Message[]): Promise<Message> {
      return { role: "assistant", content: "sorry, no JSON here" };
    },
  };

  it("uses the injected strategy when model output cannot be parsed", async () => {
    const gen = new ModelProposalGenerator(broken, customStrategy);
    const p = await gen.generate(classifyFailure(toolMissingEvents));
    expect(p.patch).toBe("CUSTOM PATCH for tool_missing");
  });
});
