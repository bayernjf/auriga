import type { FailureAnalysis } from "../analysis/failure.js";
import type { ImprovementProposal, ProposalGenerator } from "../analysis/improvement.js";
import { reviewAndApply, type Approval, type Reviewer } from "../approval/gate.js";
import { compareEval, runEvalSet, type EvalDiff, type EvalSuiteOptions, type EvalSummary, type RunCase } from "../eval/runner.js";
import { judgeEvalDiff, type CostPolicy, type EvalJudgement } from "../eval/verdict.js";
import type { EvalCase } from "../eval/eval-set.js";
import type { ImprovementBudget } from "./budget.js";
import type { VersionedPrompt } from "./versioned-prompt.js";
import type { VersionedPipeline } from "./versioned-pipeline.js";
import type { VersionedStrategy } from "./versioned-strategy.js";

/**
 * L5 meta-improvement, step one: the six-step self-optimization flow as a
 * first-class, swappable object instead of a hard-coded orchestration.
 * The production entry point (`runImprove`) delegates to a pipeline, so the
 * flow itself — not just each step's dependencies — can be replaced.
 */

/**
 * How both A/B sides are run, minus the budget the pipeline already owns: a
 * real-repo workspace, a per-case timeout, retries and sampling all belong
 * here, because a candidate judged on one lucky sample of a tiny set is not a
 * candidate anyone should approve.
 */
export type ImprovementSuiteOptions = Omit<EvalSuiteOptions, "budget">;

export interface ImprovementPipelineInput {
  failure: FailureAnalysis;
  cases: EvalCase[];
  propose: ProposalGenerator;
  /** Build a RunCase bound to one system-prompt variant. */
  makeRun: (systemPrompt: string) => RunCase;
  reviewer: Reviewer;
  budget: ImprovementBudget;
  prompt: VersionedPrompt;
  strategy?: VersionedStrategy;
  /** Versioned pipeline selection; mutated when a kind="pipeline" proposal is approved. */
  pipelineSelection?: VersionedPipeline;
  /** Cost tolerance for the A/B verdict; defaults to DEFAULT_COST_POLICY. */
  costPolicy?: CostPolicy;
  /** Suite options for both sides (repo workspace, timeout, retries, sampling). */
  suite?: ImprovementSuiteOptions;
}

export interface ImprovementPipelineResult {
  proposal: ImprovementProposal;
  diff: EvalDiff;
  /** Pass-rate-first, cost-aware ranking of the candidate. */
  judgement: EvalJudgement;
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

    let diff: EvalDiff;
    if (proposal.kind === "strategy" || proposal.kind === "pipeline") {
      // Strategy and pipeline proposals skip A/B eval: a flow change is
      // reviewed directly, and its benefit only shows up through later proposals.
      const empty: EvalSummary = { passRate: 0, totalTurns: 0, totalElapsedMs: 0, results: [] };
      diff = { baseline: empty, candidate: empty, passRateDelta: 0, turnsDelta: 0, elapsedMsDelta: 0 };
    } else {
      const baselinePrompt = input.prompt.current();
      const candidatePrompt = `${baselinePrompt}\n\n${proposal.patch}`;

      // One suite definition for both sides: only the prompt variant may
      // differ, or the A/B measures the harness instead of the candidate.
      const suite: EvalSuiteOptions = { ...input.suite, budget: input.budget };
      const baseline = await runEvalSet(input.cases, input.makeRun(baselinePrompt), suite);
      const candidate = await runEvalSet(input.cases, input.makeRun(candidatePrompt), suite);
      diff = compareEval(baseline, candidate);
    }

    const judgement = judgeEvalDiff(diff, input.costPolicy);
    const outcome = await reviewAndApply(
      proposal,
      diff,
      input.reviewer,
      input.prompt,
      input.strategy,
      input.pipelineSelection,
    );

    const result: ImprovementPipelineResult = { proposal, diff, judgement, approval: outcome.approval };
    if (outcome.appliedVersion !== undefined) result.appliedVersion = outcome.appliedVersion;
    return result;
  }
}
