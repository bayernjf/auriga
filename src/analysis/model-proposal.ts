import { randomUUID } from "node:crypto";
import type { ModelAdapter } from "../model/adapter.js";
import {
  DEFAULT_IMPROVEMENT_STRATEGY,
  strategyFromJson,
  strategyToJson,
  type ImprovementStrategy,
} from "../improvement/strategy.js";
import type { FailureAnalysis } from "./failure.js";
import { proposePromptImprovement, type ImprovementProposal, type ProposalGenerator } from "./improvement.js";

/**
 * LLM-authored prompt improvement (ADR-0008 step ④, the real version): feed
 * the failure analysis to the model and parse a JSON proposal. Falls back to
 * the (injectable) strategy generator when the model output cannot be parsed,
 * so the loop still yields a usable proposal.
 */
export class ModelProposalGenerator implements ProposalGenerator {
  private model: ModelAdapter;
  private strategy: ImprovementStrategy;

  constructor(model: ModelAdapter, strategy: ImprovementStrategy = DEFAULT_IMPROVEMENT_STRATEGY) {
    this.model = model;
    this.strategy = strategy;
  }

  async generate(failure: FailureAnalysis): Promise<ImprovementProposal> {
    const previous = this.model.feature;
    this.model.feature = "analysis";
    let resp;
    try {
      resp = await this.model.generate([{ role: "user", content: buildPrompt(failure) }], []);
    } finally {
      this.model.feature = previous;
    }
    const parsed = parseProposalJson(resp.content);
    if (!parsed) return proposePromptImprovement(failure, randomUUID(), new Date(), this.strategy);
    return {
      id: randomUUID(),
      kind: "system_prompt",
      summary: parsed.summary,
      target: "system_prompt",
      patch: parsed.patch,
      from: { category: failure.category, evidence: failure.evidence },
      createdAt: new Date().toISOString(),
    };
  }
}

function buildPrompt(failure: FailureAnalysis): string {
  const evidence = failure.evidence.map((e) => `- ${e}`).join("\n");
  return [
    "You are improving an AI coding agent's system prompt after a failed run.",
    "",
    `Failure category: ${failure.category}`,
    `Termination reason: ${failure.reason}`,
    "Evidence:",
    evidence || "(none)",
    "",
    "Propose one concrete system-prompt improvement. Reply with ONLY a JSON object:",
    '{"summary":"<one line>","patch":"<the exact instruction to append to the system prompt>"}',
  ].join("\n");
}

/**
 * LLM-authored strategy improvement (L4/L5): feed the failure analysis and the
 * current strategy to the model and parse a complete replacement strategy.
 * Falls back to the current strategy (a no-op proposal the reviewer can reject)
 * when the model output is not a usable strategy document.
 */
export class ModelStrategyProposalGenerator implements ProposalGenerator {
  private model: ModelAdapter;
  private strategy: ImprovementStrategy;

  constructor(model: ModelAdapter, strategy: ImprovementStrategy = DEFAULT_IMPROVEMENT_STRATEGY) {
    this.model = model;
    this.strategy = strategy;
  }

  async generate(failure: FailureAnalysis): Promise<ImprovementProposal> {
    const previous = this.model.feature;
    this.model.feature = "analysis";
    let resp;
    try {
      resp = await this.model.generate([{ role: "user", content: buildStrategyPrompt(failure, this.strategy) }], []);
    } finally {
      this.model.feature = previous;
    }
    const parsed = parseStrategyProposalJson(resp.content);
    if (!parsed) {
      return {
        id: randomUUID(),
        kind: "strategy",
        summary: `keep the current strategy (${this.strategy.name}): model output was not a usable strategy proposal`,
        target: "strategy",
        patch: `strategy ${this.strategy.name}`,
        strategy: this.strategy,
        from: { category: failure.category, evidence: failure.evidence },
        createdAt: new Date().toISOString(),
      };
    }
    return {
      id: randomUUID(),
      kind: "strategy",
      summary: parsed.summary,
      target: "strategy",
      patch: `strategy ${parsed.strategy.name}`,
      strategy: parsed.strategy,
      from: { category: failure.category, evidence: failure.evidence },
      createdAt: new Date().toISOString(),
    };
  }
}

function buildStrategyPrompt(failure: FailureAnalysis, strategy: ImprovementStrategy): string {
  const evidence = failure.evidence.map((e) => `- ${e}`).join("\n");
  return [
    "You are improving the improvement strategy of an AI coding agent after a failed run.",
    "",
    `Failure category: ${failure.category}`,
    `Termination reason: ${failure.reason}`,
    "Evidence:",
    evidence || "(none)",
    "",
    "Current strategy JSON:",
    strategyToJson(strategy),
    "",
    "Propose a complete replacement strategy. Reply with ONLY a JSON object:",
    '{"summary":"<one line>","strategy":{"name":"<name>","directives":{"<failure_category>":{"summary":"<one line>","patch":"<instruction>"}}}}',
    "Allowed failure categories: success, tool_missing, permission, context_lost, model_capability, prompt_insufficient, unknown.",
  ].join("\n");
}

/** Extract a summary + validated strategy from model text; robust to markdown fences. */
export function parseStrategyProposalJson(
  text: string,
): { summary: string; strategy: ImprovementStrategy } | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!obj || typeof obj !== "object" || typeof obj.summary !== "string" || obj.summary.trim() === "") return undefined;
  if (!obj.strategy || typeof obj.strategy !== "object" || Array.isArray(obj.strategy)) return undefined;
  let strategy: ImprovementStrategy;
  try {
    strategy = strategyFromJson(JSON.stringify(obj.strategy));
  } catch {
    return undefined;
  }
  if (Object.keys(strategy.directives).length === 0) return undefined;
  return { summary: obj.summary, strategy };
}

/** Extract a summary/patch pair from model text; robust to markdown fences. */
export function parseProposalJson(text: string): { summary: string; patch: string } | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const obj = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof obj.summary !== "string" || typeof obj.patch !== "string") return undefined;
    if (obj.summary.trim() === "" || obj.patch.trim() === "") return undefined;
    return { summary: obj.summary, patch: obj.patch };
  } catch {
    return undefined;
  }
}
