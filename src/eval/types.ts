import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";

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
}

/**
 * A fixed, independent task. `setup` seeds the workspace; `check` decides pass
 * from observable outcomes only, never from the model's self-report.
 */
export interface EvalCase {
  name: string;
  goal: string;
  setup?(workspace: string): void;
  check(ctx: EvalContext): boolean | Promise<boolean>;
  /** Per-case git ref for the suite's repo worktree (real-task eval). */
  repoRef?: string;
  /** Per-case timeout override, in ms. */
  timeoutMs?: number;
}
