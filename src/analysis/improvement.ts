import { randomUUID } from "node:crypto";
import type { FailureAnalysis, FailureCategory } from "./failure.js";
import {
  DEFAULT_IMPROVEMENT_STRATEGY,
  EMPTY_DIRECTIVE,
  type ImprovementStrategy,
} from "../improvement/strategy.js";

/** What an improvement changes (ADR-0008 step ④, wide-RSI scope). */
export type ImprovementKind = "system_prompt" | "add_tool" | "add_skill" | "strategy" | "pipeline";

export interface ImprovementProposal {
  id: string;
  kind: ImprovementKind;
  summary: string;
  /** Object being changed: the prompt key, tool name, or skill name. */
  target: string;
  /** The concrete change to apply. */
  patch: string;
  /** New strategy carried by kind="strategy" proposals. */
  strategy?: ImprovementStrategy;
  /** JS module path carried by kind="pipeline" proposals (switches the improvement flow). */
  pipelineModule?: string;
  from: { category: FailureCategory; evidence: string[] };
  createdAt: string;
}

/** Produces an improvement proposal from a failure analysis (ADR-0008 step ④). */
export interface ProposalGenerator {
  generate(failure: FailureAnalysis): Promise<ImprovementProposal>;
}

/**
 * Template-based proposal generator for the prompt kind. The mechanism is
 * real; richer proposal generation (LLM-authored) lives in model-proposal.ts.
 * The strategy is injectable so a caller can swap the improvement policy
 * (L4 "change the strategy") without touching the loop.
 */
export function proposePromptImprovement(
  failure: FailureAnalysis,
  id: string = randomUUID(),
  now: Date = new Date(),
  strategy: ImprovementStrategy = DEFAULT_IMPROVEMENT_STRATEGY,
): ImprovementProposal {
  const d = strategy.directives[failure.category] ?? strategy.directives.unknown ?? EMPTY_DIRECTIVE;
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
  private strategy: ImprovementStrategy;

  constructor(strategy: ImprovementStrategy = DEFAULT_IMPROVEMENT_STRATEGY) {
    this.strategy = strategy;
  }

  async generate(failure: FailureAnalysis): Promise<ImprovementProposal> {
    return proposePromptImprovement(failure, randomUUID(), new Date(), this.strategy);
  }
}
