import type { FailureAnalysis } from "../analysis/failure.js";
import { TemplateProposalGenerator, type ImprovementProposal, type ProposalGenerator } from "../analysis/improvement.js";
import { reviewAndApply, type Approval, type Reviewer } from "../approval/gate.js";
import { compareEval, runEvalSet, type EvalDiff, type EvalSuiteOptions, type RunCase } from "../eval/runner.js";
import { judgeEvalDiff, type CostPolicy, type EvalJudgement } from "../eval/verdict.js";
import type { EvalCase } from "../eval/eval-set.js";
import type { ImprovementBudget } from "./budget.js";
import type { VersionedPrompt } from "./versioned-prompt.js";

/**
 * End-to-end self-optimization orchestration (ADR-0008 step ②–⑥):
 * classify is done by the caller, then propose → eval A/B → review → apply.
 * Baseline and candidate run functions are injected so the loop stays testable
 * and each side binds the prompt variant it should exercise.
 */

export interface SelfOptimizationDeps {
  runBaseline: RunCase;
  runCandidate: RunCase;
  reviewer: Reviewer;
  budget: ImprovementBudget;
  /** Proposal generator; defaults to the template-based one (LLM-aware later). */
  propose?: ProposalGenerator;
  /** Cost tolerance for the A/B verdict; defaults to DEFAULT_COST_POLICY. */
  costPolicy?: CostPolicy;
}

export interface OptimizationResult {
  proposal: ImprovementProposal;
  diff: EvalDiff;
  /** Pass-rate-first, cost-aware ranking of the candidate. */
  judgement: EvalJudgement;
  approval: Approval;
  /** Version applied when approved; absent when rejected. */
  appliedVersion?: number;
}

export async function runSelfOptimization(
  failure: FailureAnalysis,
  cases: EvalCase[],
  deps: SelfOptimizationDeps,
  prompt: VersionedPrompt,
): Promise<OptimizationResult> {
  const proposal = await (deps.propose ?? new TemplateProposalGenerator()).generate(failure);
  const options: EvalSuiteOptions = { budget: deps.budget };
  const baseline = await runEvalSet(cases, deps.runBaseline, options);
  const candidate = await runEvalSet(cases, deps.runCandidate, options);
  const diff = compareEval(baseline, candidate);
  const judgement = judgeEvalDiff(diff, deps.costPolicy);
  const outcome = await reviewAndApply(proposal, diff, deps.reviewer, prompt);
  const result: OptimizationResult = { proposal, diff, judgement, approval: outcome.approval };
  if (outcome.appliedVersion !== undefined) result.appliedVersion = outcome.appliedVersion;
  return result;
}
