import { randomUUID } from "node:crypto";
import type { FailureAnalysis, FailureCategory } from "./failure.js";

/** What an improvement changes (ADR-0008 step ④, wide-RSI scope). */
export type ImprovementKind = "system_prompt" | "add_tool" | "add_skill";

export interface ImprovementProposal {
  id: string;
  kind: ImprovementKind;
  summary: string;
  /** Object being changed: the prompt key, tool name, or skill name. */
  target: string;
  /** The concrete change to apply. */
  patch: string;
  from: { category: FailureCategory; evidence: string[] };
  createdAt: string;
}

/** Produces an improvement proposal from a failure analysis (ADR-0008 step ④). */
export interface ProposalGenerator {
  generate(failure: FailureAnalysis): Promise<ImprovementProposal>;
}

const PROMPT_DIRECTIVES: Record<FailureCategory, { summary: string; patch: string }> = {
  success: { summary: "no change", patch: "" },
  tool_missing: {
    summary: "ground the model in the available tool set",
    patch: "Before calling a tool, confirm it exists in the available tool list; never invent tool names.",
  },
  permission: {
    summary: "prefer allowed tools",
    patch: "Prefer tools that are allowed; do not attempt blocked operations.",
  },
  context_lost: {
    summary: "keep outputs compact and summarize early",
    patch: "Keep outputs short and prefer concise edits so the context window is not exhausted.",
  },
  model_capability: {
    summary: "recover from non-progress",
    patch: "If the same state repeats, stop and state what is blocking progress instead of retrying.",
  },
  prompt_insufficient: {
    summary: "clarify the goal",
    patch: "Restate the goal and its acceptance criteria before acting.",
  },
  unknown: { summary: "inspect before changing", patch: "" },
};

/**
 * Template-based proposal generator for the prompt kind. The mechanism is
 * real; richer proposal generation (LLM-authored) lives in model-proposal.ts.
 */
export function proposePromptImprovement(
  failure: FailureAnalysis,
  id: string = randomUUID(),
  now: Date = new Date(),
): ImprovementProposal {
  const d = PROMPT_DIRECTIVES[failure.category];
  return {
    id,
    kind: "system_prompt",
    summary: d.summary,
    target: "system_prompt",
    patch: d.patch,
    from: { category: failure.category, evidence: failure.evidence },
    createdAt: now.toISOString(),
  };
}

/** Template generator wrapped behind the ProposalGenerator interface. */
export class TemplateProposalGenerator implements ProposalGenerator {
  async generate(failure: FailureAnalysis): Promise<ImprovementProposal> {
    return proposePromptImprovement(failure);
  }
}
