import { fileURLToPath } from "node:url";
import { loadEvalSet } from "./load.js";
import type { EvalCase } from "./types.js";

export type { EvalCase, EvalContext } from "./types.js";
export {
  answerMatches,
  assistantText,
  commandSucceeds,
  completed,
  fileContains,
  fileEquals,
  fileExists,
  gitUnchanged,
  hiddenTest,
} from "./asserts.js";
export {
  DEFAULT_COST_POLICY,
  formatJudgement,
  judgeEvalDiff,
  type CostPolicy,
  type EvalJudgement,
  type EvalVerdict,
} from "./verdict.js";

const BASELINE_URL = new URL("../../evals/baseline.json", import.meta.url);

let baseline: EvalCase[] | undefined;

/**
 * Built-in baseline eval set. Its cases live in `evals/baseline.json` — the
 * external, auditable form — so the in-code default and the on-disk set share a
 * single source of truth and cannot drift.
 *
 * The file ships with the repository and not with the published package, so it
 * is read on first use instead of at import time: importing the CLI must work
 * without it.
 */
export function getBaselineEvalSet(): EvalCase[] {
  baseline ??= loadEvalSet(fileURLToPath(BASELINE_URL));
  return baseline;
}
