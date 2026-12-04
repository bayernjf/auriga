import type { EvalDiff } from "./runner.js";

/**
 * Cost as the second criterion (handoff P0 remainder).
 *
 * Pass rate alone cannot rank two candidates that both pass everything, which
 * is exactly where the eval sets sit today: `ark-code-latest` scores 100% on
 * every set, so only cost separates a real improvement from a lucky one.
 * `judgeEvalDiff` turns an A/B diff into a verdict that keeps pass rate
 * authoritative and uses turns/wall-clock as the tie-breaker.
 *
 * Token usage is not part of the cost yet: `ModelAdapter` does not expose
 * usage, so turns stay the token proxy (same framing as `budget.ts`).
 */

export type EvalVerdict = "better" | "equal" | "mixed" | "worse";

export interface CostPolicy {
  /** Relative turns increase tolerated before cost counts as a regression. */
  maxTurnsRegression: number;
  /** Relative elapsed increase tolerated before cost counts as a regression. */
  maxElapsedRegression: number;
}

/** 10% slack: below that, run-to-run noise is not worth a human decision. */
export const DEFAULT_COST_POLICY: CostPolicy = {
  maxTurnsRegression: 0.1,
  maxElapsedRegression: 0.1,
};

export interface EvalJudgement {
  verdict: EvalVerdict;
  /** Human-readable evidence behind the verdict, in display order. */
  reasons: string[];
  passRateDelta: number;
  turnsDelta: number;
  elapsedMsDelta: number;
  costRegressed: boolean;
}

/** An increase counts as a regression only when it exceeds the tolerance. */
function regressed(delta: number, base: number, tolerance: number): boolean {
  if (delta <= 0) return false;
  if (base <= 0) return true;
  return delta / base > tolerance;
}

/**
 * Rank a candidate against its baseline. Pass rate decides first; cost only
 * breaks ties, except that a candidate which buys pass rate with a large cost
 * increase is reported as `mixed` so a human makes that trade-off explicitly.
 */
export function judgeEvalDiff(diff: EvalDiff, policy: CostPolicy = DEFAULT_COST_POLICY): EvalJudgement {
  const { passRateDelta, turnsDelta, elapsedMsDelta } = diff;

  if (diff.baseline.results.length === 0 && diff.candidate.results.length === 0) {
    return {
      verdict: "equal",
      reasons: ["no eval runs to compare (strategy proposals skip A/B)"],
      passRateDelta,
      turnsDelta,
      elapsedMsDelta,
      costRegressed: false,
    };
  }

  const turnsRegressed = regressed(turnsDelta, diff.baseline.totalTurns, policy.maxTurnsRegression);
  const elapsedRegressed = regressed(elapsedMsDelta, diff.baseline.totalElapsedMs, policy.maxElapsedRegression);
  const costRegressed = turnsRegressed || elapsedRegressed;
  const reasons: string[] = [];

  let verdict: EvalVerdict;
  if (passRateDelta > 0) {
    if (costRegressed) {
      verdict = "mixed";
      reasons.push(`pass rate up by ${passRateDelta} but cost regressed beyond tolerance`);
    } else {
      verdict = "better";
      reasons.push(`pass rate up by ${passRateDelta} with no cost regression`);
    }
  } else if (passRateDelta < 0) {
    verdict = "worse";
    reasons.push(`pass rate down by ${Math.abs(passRateDelta)}`);
    if (turnsDelta < 0 || elapsedMsDelta < 0) {
      reasons.push("cheaper, but a cheaper candidate that passes less is still worse");
    }
  } else if (costRegressed) {
    verdict = "worse";
    reasons.push("same pass rate but costlier: the candidate is strictly dominated");
  } else if (turnsDelta < 0 || elapsedMsDelta < 0) {
    verdict = "better";
    reasons.push("same pass rate at lower cost");
  } else {
    verdict = "equal";
    reasons.push("no change in pass rate or cost");
  }

  if (turnsRegressed) reasons.push(`turns +${turnsDelta} on ${diff.baseline.totalTurns}`);
  if (elapsedRegressed) reasons.push(`elapsed +${elapsedMsDelta}ms on ${diff.baseline.totalElapsedMs}ms`);

  return { verdict, reasons, passRateDelta, turnsDelta, elapsedMsDelta, costRegressed };
}

/** Verdict block for the human reviewer and CLI output. */
export function formatJudgement(j: EvalJudgement): string {
  return [`Verdict: ${j.verdict}`, ...j.reasons.map((r) => `  - ${r}`)].join("\n");
}
