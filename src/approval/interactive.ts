import type { ImprovementProposal } from "../analysis/improvement.js";
import type { EvalDiff } from "../eval/runner.js";
import { DEFAULT_COST_POLICY, formatJudgement, judgeEvalDiff, type CostPolicy } from "../eval/verdict.js";
import type { Approval, Reviewer } from "./gate.js";

/**
 * Interactive approval gate (ADR-0008 gate: "approval is a person"). A reviewer
 * that asks a human through an injected `ask` function — the CLI supplies a
 * readline-backed prompt, tests supply a canned answer.
 */

export type Ask = (question: string) => Promise<string>;

const YES = new Set(["y", "yes", "approve"]);
const NO = new Set(["n", "no", "reject"]);

export function interactiveReviewer(ask: Ask, reviewerName = "owner"): Reviewer {
  return async (proposal: ImprovementProposal, diff: EvalDiff): Promise<Approval> => {
    const question = formatReview(proposal, diff);
    for (;;) {
      const answer = (await ask(question)).trim().toLowerCase();
      if (YES.has(answer)) {
        return {
          proposalId: proposal.id,
          decision: "approved",
          reviewer: reviewerName,
          decidedAt: new Date().toISOString(),
        };
      }
      if (NO.has(answer)) {
        return {
          proposalId: proposal.id,
          decision: "rejected",
          reviewer: reviewerName,
          decidedAt: new Date().toISOString(),
        };
      }
    }
  };
}

/** Human-readable proposal + A/B diff + verdict, also asserted directly in tests. */
export function formatReview(
  proposal: ImprovementProposal,
  diff: EvalDiff,
  costPolicy: CostPolicy = DEFAULT_COST_POLICY,
): string {
  const evidence = proposal.from.evidence.map((e) => `  - ${e}`).join("\n");
  return [
    "Improvement proposal:",
    `  id: ${proposal.id}`,
    `  kind: ${proposal.kind}`,
    `  target: ${proposal.target}`,
    `  summary: ${proposal.summary}`,
    `  category: ${proposal.from.category}`,
    `  evidence:`,
    evidence || "  (none)",
    `  patch: ${proposal.patch}`,
    "",
    "Eval A/B:",
    `  baseline passRate: ${diff.baseline.passRate}`,
    `  candidate passRate: ${diff.candidate.passRate}`,
    `  passRateDelta: ${diff.passRateDelta}`,
    `  turnsDelta: ${diff.turnsDelta}`,
    `  elapsedMsDelta: ${diff.elapsedMsDelta}`,
    "",
    formatJudgement(judgeEvalDiff(diff, costPolicy)),
    "",
    "Approve and apply this proposal? (y/n): ",
  ].join("\n");
}
