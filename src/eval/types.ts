import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";

export interface TrustedEvalDeps {
  /** Host repository whose dependency directories are trusted grading inputs. */
  repoPath: string;
  /** Dependency directories copied from the host repo (e.g. node_modules). */
  dirs: string[];
}

/**
 * Everything a case can assert on: how the run ended, its full event log, and
 * the isolated workspace it ran in. Workspace assertions are what make the set
 * independent — "the agent said done" is not evidence that a file was written
 * (ADR-0008 gate: "eval independent").
 */
export interface EvalContext {
  term: Termination;
  events: LogEvent[];
  workspace: string;
  /**
   * Present in repo-based runs when the harness has a trusted host checkout
   * available to refresh gitignored dependency dirs before grading.
   */
  trustedDeps?: TrustedEvalDeps;
}

/**
 * A check's verdict. A case that can say *why* it failed returns an object, so
 * a report can classify a failure instead of only repeating the run's
 * termination reason (which is "completed" whenever the agent simply stopped).
 */
export type CheckResult = boolean | { passed: boolean; reason?: string; detail?: string };

/** Normalize a verdict into its boolean and any failure reason/detail it carries. */
export function readVerdict(verdict: CheckResult): { passed: boolean; reason?: string; detail?: string } {
  return typeof verdict === "boolean" ? { passed: verdict } : verdict;
}

/**
 * A fixed, independent task. `setup` seeds the workspace; `check` decides pass
 * from observable outcomes only, never from the model's self-report.
 */
export interface EvalCase {
  name: string;
  goal: string;
  setup?(workspace: string): void;
  check(ctx: EvalContext): CheckResult | Promise<CheckResult>;
  /** Per-case git ref for the suite's repo worktree (real-task eval). */
  repoRef?: string;
  /** Per-case timeout override, in ms. */
  timeoutMs?: number;
  /** Per-case turn cap override; falls back to the suite's `maxTurns`. */
  maxTurns?: number;
}
