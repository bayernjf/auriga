import type { TerminationReason } from "../types.js";

/**
 * Process exit codes for non-interactive runs.
 *
 * Before this existed, `-p` always exited 0: a run that hit an error, ran out
 * of turns or was aborted looked exactly like a completed one to whatever
 * spawned auriga. Integrations must be able to tell success from failure
 * without parsing stdout.
 */

/** The run finished normally (`completed`). */
export const EXIT_SUCCESS = 0;

/** The run did not finish normally: `error`, `max_turns`, `loop_detected`, `aborted`. */
export const EXIT_RUN_FAILED = 1;

/** Invalid usage or configuration: unknown option, missing value, illegal value, no real model under `-p`. */
export const EXIT_USAGE = 2;

/** Exit code for a finished run; only `completed` counts as success. */
export function exitCodeForReason(reason: TerminationReason): number {
  return reason === "completed" ? EXIT_SUCCESS : EXIT_RUN_FAILED;
}
