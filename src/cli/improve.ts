import { classifyFailure, type FailureAnalysis } from "../analysis/failure.js";
import type { ImprovementProposal, ProposalGenerator } from "../analysis/improvement.js";
import type { Reviewer } from "../approval/gate.js";
import type { EvalDiff, RunCase } from "../eval/runner.js";
import type { EvalJudgement } from "../eval/verdict.js";
import type { EvalCase } from "../eval/eval-set.js";
import type { CostPolicy } from "../eval/verdict.js";
import type { ImprovementBudget } from "../improvement/budget.js";
import { DefaultImprovementPipeline, type ImprovementPipeline, type ImprovementSuiteOptions } from "../improvement/pipeline.js";
import type { VersionedPrompt } from "../improvement/versioned-prompt.js";
import type { VersionedPipeline } from "../improvement/versioned-pipeline.js";
import type { VersionedStrategy } from "../improvement/versioned-strategy.js";
import { FileEventLog } from "../log/file-event-log.js";

/**
 * CLI orchestration for the self-optimization loop (ADR-0008 step ②–⑥).
 * Unlike `runSelfOptimization` — whose baseline/candidate runs are injected
 * before the proposal exists — this builds the candidate after the proposal is
 * known, so both eval sides can bind the exact prompt variant they exercise.
 */

export interface ImproveOptions {
  /** Failure log to read (JSONL, the single source of truth). */
  logFile: string;
  /** Versioned prompt loaded from disk; mutated on approval. */
  prompt: VersionedPrompt;
  /** Versioned strategy; mutated when a kind="strategy" proposal is approved. */
  strategy?: VersionedStrategy;
  propose: ProposalGenerator;
  cases: EvalCase[];
  /** Build a RunCase bound to one system-prompt variant. */
  makeRun: (systemPrompt: string) => RunCase;
  reviewer: Reviewer;
  budget: ImprovementBudget;
  /** Flow to run; defaults to the built-in propose → eval → review pipeline. */
  pipeline?: ImprovementPipeline;
  /** Versioned pipeline selection; mutated when a kind="pipeline" proposal is approved. */
  pipelineSelection?: VersionedPipeline;
  /** Cost tolerance for the A/B verdict; defaults to DEFAULT_COST_POLICY. */
  costPolicy?: CostPolicy;
  /** Suite options for both A/B sides (repo workspace, timeout, retries, sampling). */
  suite?: ImprovementSuiteOptions;
}

export interface ImproveResult {
  failure: FailureAnalysis;
  /** Present only when the loop ran (a failure was classified). */
  proposal?: ImprovementProposal;
  diff?: EvalDiff;
  /** Present with `diff`; absent when the loop was skipped. */
  judgement?: EvalJudgement;
  approved: boolean;
  /** Version applied when approved; absent when rejected or skipped. */
  appliedVersion?: number;
  /** The prompt after this run (equal to the baseline when rejected). */
  promptAfter: string;
}

export async function runImprove(options: ImproveOptions): Promise<ImproveResult> {
  const log = FileEventLog.load(options.logFile);
  const failure = classifyFailure(log.events);

  // A completed run has nothing to improve: report and stop before spending any
  // proposal/eval budget.
  if (!failure.failed) {
    return {
      failure,
      approved: false,
      promptAfter: options.prompt.current(),
    };
  }

  const pipeline = options.pipeline ?? new DefaultImprovementPipeline();
  const outcome = await pipeline.run({
    failure,
    cases: options.cases,
    propose: options.propose,
    makeRun: options.makeRun,
    reviewer: options.reviewer,
    budget: options.budget,
    prompt: options.prompt,
    ...(options.strategy !== undefined ? { strategy: options.strategy } : {}),
    ...(options.pipelineSelection !== undefined ? { pipelineSelection: options.pipelineSelection } : {}),
    ...(options.costPolicy !== undefined ? { costPolicy: options.costPolicy } : {}),
    ...(options.suite !== undefined ? { suite: options.suite } : {}),
  });

  const result: ImproveResult = {
    failure,
    proposal: outcome.proposal,
    diff: outcome.diff,
    judgement: outcome.judgement,
    approved: outcome.approval.decision === "approved",
    promptAfter: options.prompt.current(),
  };
  if (outcome.appliedVersion !== undefined) result.appliedVersion = outcome.appliedVersion;
  return result;
}
