import type { ImprovementProposal } from "../analysis/improvement.js";
import type { EvalDiff } from "../eval/runner.js";
import type { VersionedPrompt } from "../improvement/versioned-prompt.js";

/**
 * Human approval gate (ADR-0008 gate: "approval is a person"). A proposal only
 * reaches the versioned prompt after a reviewer approves it against the eval
 * diff; a rejection leaves the prompt untouched.
 */

export type ApprovalDecision = "approved" | "rejected";

export interface Approval {
  proposalId: string;
  decision: ApprovalDecision;
  reviewer: string;
  note?: string;
  decidedAt: string;
}

export interface ReviewOutcome {
  proposal: ImprovementProposal;
  approval: Approval;
  /** Version applied when approved; absent when rejected. */
  appliedVersion?: number;
}

export type Reviewer = (proposal: ImprovementProposal, diff: EvalDiff) => Promise<Approval>;

/** Review a proposal against its eval diff, then apply or leave it alone. */
export async function reviewAndApply(
  proposal: ImprovementProposal,
  diff: EvalDiff,
  reviewer: Reviewer,
  prompt: VersionedPrompt,
  now: Date = new Date(),
): Promise<ReviewOutcome> {
  const approval = await reviewer(proposal, diff);
  if (approval.decision === "rejected") {
    return { proposal, approval };
  }
  const nextPrompt = `${prompt.current()}\n\n${proposal.patch}`;
  const appliedVersion = prompt.apply(nextPrompt, proposal.id, now);
  return { proposal, approval, appliedVersion };
}
