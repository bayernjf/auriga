import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";

/**
 * A fixed, independent task for the self-optimization loop (ADR-0008 gate:
 * "eval independent"). Pass is a pure predicate over the run's termination and
 * log, so a case can assert side effects, not just "the agent said done".
 */
export interface EvalCase {
  name: string;
  goal: string;
  pass(term: Termination, events: LogEvent[]): boolean;
}

/** Baseline acceptance: the run completed (tool-side asserts can override). */
export function passOnComplete(term: Termination): boolean {
  return term.reason === "completed";
}

/** Starter set exercising the three built-in tools (read / write / shell). */
export const BASELINE_EVAL_SET: EvalCase[] = [
  { name: "read-file", goal: "Read the file README.md and report its contents.", pass: passOnComplete },
  { name: "write-file", goal: "Write the text 'ok' to a file named eval.txt.", pass: passOnComplete },
  { name: "run-shell", goal: "Run `node --version` and report the output.", pass: passOnComplete },
];
