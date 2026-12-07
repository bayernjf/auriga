import { randomUUID } from "node:crypto";
import type { ModelAdapter } from "../model/adapter.js";
import { DEFAULT_IMPROVEMENT_STRATEGY, type ImprovementStrategy } from "../improvement/strategy.js";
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
