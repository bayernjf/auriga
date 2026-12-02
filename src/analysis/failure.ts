import type { LogEvent } from "../log/events.js";
import type { TerminationReason } from "../types.js";

/**
 * Failure categories for the self-optimization loop (ADR-0008 step ③).
 * `permission` and `prompt_insufficient` are reserved: today's registry has no
 * allow/deny policy and quality failures need the eval set (M6-3) to observe.
 */
export type FailureCategory =
  | "success"
  | "aborted"
  | "tool_missing"
  | "permission"
  | "context_lost"
  | "model_capability"
  | "prompt_insufficient"
  | "unknown";

export interface FailureAnalysis {
  failed: boolean;
  category: FailureCategory;
  reason: TerminationReason | "no_termination";
  /** Log-derived signals that drove the classification. */
  evidence: string[];
  /** Improvement direction; feeds the proposal step (M6-2). */
  suggestion: string;
}

/**
 * Classify a run from its event log only — the log is the single source of
 * truth, so this stays replayable and registry-independent (M3 philosophy).
 */
export function classifyFailure(events: readonly LogEvent[]): FailureAnalysis {
  const termEvent = events.find((e) => e.type === "termination");
  if (!termEvent) {
    return {
      failed: true,
      category: "unknown",
      reason: "no_termination",
      evidence: ["no termination event recorded"],
      suggestion: "inspect the log; the run did not record how it ended",
    };
  }

  const term = termEvent.term;
  if (term.reason === "aborted") {
    return {
      failed: false,
      category: "aborted",
      reason: "aborted",
      evidence: ["user aborted the run"],
      suggestion: "none",
    };
  }

  if (term.reason === "completed") {
    return {
      failed: false,
      category: "success",
      reason: "completed",
      evidence: ["termination completed"],
      suggestion: "none",
    };
  }

  if (term.reason === "error") {
    if (term.lastOutput.includes("tool not allowed")) {
      return {
        failed: true,
        category: "tool_missing",
        reason: "error",
        evidence: [term.lastOutput],
        suggestion: "register the missing tool or fix the call name",
      };
    }
    return {
      failed: true,
      category: "model_capability",
      reason: "error",
      evidence: [term.lastOutput],
      suggestion: "check the model endpoint; the generate call failed",
    };
  }

  if (term.reason === "loop_detected") {
    return {
      failed: true,
      category: "model_capability",
      reason: "loop_detected",
      evidence: ["repeated assistant signatures forced the loop detector"],
      suggestion: "strengthen the system prompt or switch model",
    };
  }

  // max_turns: distinguish an exhausted output window from a model that never
  // converged within budget.
  const truncated = events.some(
    (e) => e.type === "assistant" && e.message.finishReason === "length",
  );
  if (truncated) {
    return {
      failed: true,
      category: "context_lost",
      reason: "max_turns",
      evidence: ["an assistant output hit the token limit"],
      suggestion: "raise the output budget or compress context earlier",
    };
  }
  return {
    failed: true,
    category: "model_capability",
    reason: "max_turns",
    evidence: [`reached ${term.turns} turns without completing`],
    suggestion: "strengthen the system prompt or split the goal",
  };
}
