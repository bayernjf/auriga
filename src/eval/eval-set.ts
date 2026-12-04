import { fileURLToPath } from "node:url";
import { loadEvalSet } from "./load.js";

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

/**
 * Built-in baseline eval set. Its cases live in `evals/baseline.json` — the
 * external, auditable form — so the in-code default and the on-disk set share a
 * single source of truth and cannot drift.
 */
export const BASELINE_EVAL_SET = loadEvalSet(fileURLToPath(BASELINE_URL));
