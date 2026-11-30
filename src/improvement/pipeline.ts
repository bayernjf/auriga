import type { FailureAnalysis } from "../analysis/failure.js";
import type { ImprovementProposal, ProposalGenerator } from "../analysis/improvement.js";
import { reviewAndApply, type Approval, type Reviewer } from "../approval/gate.js";
import { compareEval, runEvalSet, type EvalDiff, type RunCase } from "../eval/runner.js";
import type { EvalCase } from "../eval/eval-set.js";
import type { ImprovementBudget } from "./budget.js";
import type { VersionedPrompt } from "./versioned-prompt.js";

/**
 * L5 meta-improvement, step one: the six-step self-optimization flow as a
 * first-class, swappable object instead of a hard-coded orchestration.
 * The production entry point (`runImprove`) delegates to a pipeline, so the
 * flow itself — not just each step's dependencies — can be replaced.
 */

export interface ImprovementPipelineInput {
  failure: FailureAnalysis;
  cases: EvalCase[];
  propose: ProposalGenerator;
  /** Build a RunCase bound to one system-prompt variant. */
  makeRun: (systemPrompt: string) => RunCase;
  reviewer: Reviewer;
  budget: ImprovementBudget;
  prompt: VersionedPrompt;
}

export interface ImprovementPipelineResult {
  proposal: ImprovementProposal;
  diff: EvalDiff;
  approval: Approval;
  /** Version applied when approved; absent when rejected. */
  appliedVersion?: number;
}

export interface ImprovementPipeline {
  run(input: ImprovementPipelineInput): Promise<ImprovementPipelineResult>;
}

/**
 * The built-in flow (ADR-0008 step ②–⑥): propose → eval baseline → eval
 * candidate → compare → review → apply. The candidate prompt is bound after
 * the proposal exists, so each eval side exercises its exact prompt variant.
 */
export class DefaultImprovementPipeline implements ImprovementPipeline {
  async run(input: ImprovementPipelineInput): Promise<ImprovementPipelineResult> {
    const proposal = await input.propose.generate(input.failure);
    const baselinePrompt = input.prompt.current();
    const candidatePrompt = `${baselinePrompt}\n\n${proposal.patch}`;

    const suite = { budget: input.budget };
    const baseline = await runEvalSet(input.cases, input.makeRun(baselinePrompt), suite);
    const candidate = await runEvalSet(input.cases, input.makeRun(candidatePrompt), suite);
    const diff = compareEval(baseline, candidate);

    const outcome = await reviewAndApply(proposal, diff, input.reviewer, input.prompt);

    const result: ImprovementPipelineResult = { proposal, diff, approval: outcome.approval };
    if (outcome.appliedVersion !== undefined) result.appliedVersion = outcome.appliedVersion;
    return result;
  }
}
