import { classifyFailure, type FailureAnalysis } from "../analysis/failure.js";
import type { ImprovementProposal, ProposalGenerator } from "../analysis/improvement.js";
import { reviewAndApply, type Reviewer } from "../approval/gate.js";
import { compareEval, runEvalSet, type EvalDiff, type RunCase } from "../eval/runner.js";
import type { EvalCase } from "../eval/eval-set.js";
import type { ImprovementBudget } from "../improvement/budget.js";
import type { VersionedPrompt } from "../improvement/versioned-prompt.js";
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
  propose: ProposalGenerator;
  cases: EvalCase[];
  /** Build a RunCase bound to one system-prompt variant. */
  makeRun: (systemPrompt: string) => RunCase;
  reviewer: Reviewer;
  budget: ImprovementBudget;
}

export interface ImproveResult {
  failure: FailureAnalysis;
  /** Present only when the loop ran (a failure was classified). */
  proposal?: ImprovementProposal;
  diff?: EvalDiff;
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

  const proposal = await options.propose.generate(failure);
  const baselinePrompt = options.prompt.current();
  const candidatePrompt = `${baselinePrompt}\n\n${proposal.patch}`;

  const suite = { budget: options.budget };
  const baseline = await runEvalSet(options.cases, options.makeRun(baselinePrompt), suite);
  const candidate = await runEvalSet(options.cases, options.makeRun(candidatePrompt), suite);
  const diff = compareEval(baseline, candidate);

  const outcome = await reviewAndApply(proposal, diff, options.reviewer, options.prompt);

  const result: ImproveResult = {
    failure,
    proposal,
    diff,
    approved: outcome.approval.decision === "approved",
    promptAfter: options.prompt.current(),
  };
  if (outcome.appliedVersion !== undefined) result.appliedVersion = outcome.appliedVersion;
  return result;
}
