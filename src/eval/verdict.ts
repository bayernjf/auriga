import { estimateNoise, type EvalDiff, type EvalNoise, type EvalSummary } from "./runner.js";

/**
 * Cost as the second criterion (handoff P0 remainder).
 *
 * Pass rate alone cannot rank two candidates that both pass everything, which
 * is exactly where the eval sets sit today: `ark-code-latest` scores 100% on
 * every set, so only cost separates a real improvement from a lucky one.
 * `judgeEvalDiff` turns an A/B diff into a verdict that keeps pass rate
 * authoritative and uses turns, wall-clock and tokens as the tie-breaker.
 *
 * Cost numbers move on their own from run to run. When both sides were
 * sampled, the verdict measures that movement first and refuses to read a
 * change the size of it as a change at all.
 */

export type EvalVerdict = "better" | "equal" | "mixed" | "worse";

export interface CostPolicy {
  /** Relative turns increase tolerated before cost counts as a regression. */
  maxTurnsRegression: number;
  /** Relative elapsed increase tolerated before cost counts as a regression. */
  maxElapsedRegression: number;
  /** Relative token increase tolerated; only applied when both sides reported usage. */
  maxTokensRegression?: number;
}

/**
 * Slack below which a cost move is not worth a human decision. It applies to
 * runs that were not sampled; a sampled comparison widens it to the measured
 * run-to-run noise whenever that is larger.
 */
export const DEFAULT_COST_POLICY: CostPolicy = {
  maxTurnsRegression: 0.1,
  maxElapsedRegression: 0.1,
  maxTokensRegression: 0.1,
};

export interface EvalJudgement {
  verdict: EvalVerdict;
  /** Human-readable evidence behind the verdict, in display order. */
  reasons: string[];
  passRateDelta: number;
  turnsDelta: number;
  elapsedMsDelta: number;
  /** Token delta, when both sides reported usage. */
  tokensDelta?: number;
  costRegressed: boolean;
  /**
   * Run-to-run spread measured on both sides, present when each was sampled at
   * least twice. Cost moves no larger than this were not counted.
   */
  noise?: EvalNoise;
}

/** An increase counts as a regression only when it exceeds the tolerance. */
function regressed(delta: number, base: number, tolerance: number): boolean {
  if (delta <= 0) return false;
  if (base <= 0) return true;
  return delta / base > tolerance;
}

/**
 * A pass rate is a share of runs, so its delta is often a fraction with no
 * short decimal form (one run in three); reasons print it as a short number.
 */
const shown = (n: number): number => Number(n.toFixed(4));

/** The wider of the two sides' measured spread, metric by metric. */
function jointNoise(baseline: EvalSummary, candidate: EvalSummary): EvalNoise | undefined {
  const b = estimateNoise(baseline);
  const c = estimateNoise(candidate);
  if (!b || !c) return undefined;
  const tokens = b.tokens !== undefined && c.tokens !== undefined ? Math.max(b.tokens, c.tokens) : undefined;
  return {
    runs: Math.min(b.runs, c.runs),
    turns: Math.max(b.turns, c.turns),
    elapsedMs: Math.max(b.elapsedMs, c.elapsedMs),
    ...(tokens !== undefined ? { tokens } : {}),
  };
}

/**
 * Rank a candidate against its baseline. Pass rate decides first; cost only
 * breaks ties, except that a candidate which buys pass rate with a large cost
 * increase is reported as `mixed` so a human makes that trade-off explicitly.
 *
 * A cost move counts only when it is both beyond the tolerance and larger than
 * the run-to-run noise the two sides showed. With one sample per side there is
 * no noise to measure and the tolerance alone decides, as before.
 */
export function judgeEvalDiff(diff: EvalDiff, policy: CostPolicy = DEFAULT_COST_POLICY): EvalJudgement {
  const { passRateDelta, turnsDelta, elapsedMsDelta } = diff;
  const tokensDelta = diff.tokensDelta;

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

  const noise = jointNoise(diff.baseline, diff.candidate);
  const spread = { turns: noise?.turns ?? 0, elapsedMs: noise?.elapsedMs ?? 0, tokens: noise?.tokens ?? 0 };
  const beyondNoise = (delta: number, seen: number): boolean => Math.abs(delta) > seen;

  const tokensTolerance = policy.maxTokensRegression ?? DEFAULT_COST_POLICY.maxTokensRegression ?? 0.1;
  const turnsRegressed =
    beyondNoise(turnsDelta, spread.turns) && regressed(turnsDelta, diff.baseline.totalTurns, policy.maxTurnsRegression);
  const elapsedRegressed =
    beyondNoise(elapsedMsDelta, spread.elapsedMs) &&
    regressed(elapsedMsDelta, diff.baseline.totalElapsedMs, policy.maxElapsedRegression);
  // Tokens only count when both sides reported usage: a missing number must
  // never read as "cheaper".
  const tokensRegressed =
    tokensDelta !== undefined &&
    beyondNoise(tokensDelta, spread.tokens) &&
    regressed(tokensDelta, diff.baseline.totalUsage?.totalTokens ?? 0, tokensTolerance);
  const costRegressed = turnsRegressed || elapsedRegressed || tokensRegressed;
  // Cheaper means cheaper beyond the noise, on the two dimensions that can make
  // an equal-pass-rate candidate better.
  const cheaper = turnsDelta < -spread.turns || elapsedMsDelta < -spread.elapsedMs;
  const moved = turnsDelta !== 0 || elapsedMsDelta !== 0 || tokensDelta !== 0;
  const reasons: string[] = [];

  let verdict: EvalVerdict;
  if (passRateDelta > 0) {
    if (costRegressed) {
      verdict = "mixed";
      reasons.push(`pass rate up by ${shown(passRateDelta)} but cost regressed beyond tolerance`);
    } else {
      verdict = "better";
      reasons.push(`pass rate up by ${shown(passRateDelta)} with no cost regression`);
    }
  } else if (passRateDelta < 0) {
    verdict = "worse";
    reasons.push(`pass rate down by ${shown(Math.abs(passRateDelta))}`);
    if (cheaper) {
      reasons.push("cheaper, but a cheaper candidate that passes less is still worse");
    }
  } else if (costRegressed) {
    verdict = "worse";
    reasons.push("same pass rate but costlier: the candidate is strictly dominated");
  } else if (cheaper) {
    verdict = "better";
    reasons.push("same pass rate at lower cost");
  } else {
    verdict = "equal";
    reasons.push(
      noise && moved ? "same pass rate; the cost differences are within run-to-run noise" : "no change in pass rate or cost",
    );
  }
  // A sampled pass rate is a count in disguise: 3 of 3 against 2 of 3 is one run.
  if (noise && passRateDelta !== 0) {
    reasons.push(`pass rate is a share of ${noise.runs} sample(s) per case; read it as a count, not a rate`);
  }

  if (turnsRegressed) reasons.push(`turns +${turnsDelta} on ${diff.baseline.totalTurns}`);
  if (elapsedRegressed) reasons.push(`elapsed +${elapsedMsDelta}ms on ${diff.baseline.totalElapsedMs}ms`);
  if (tokensRegressed) reasons.push(`tokens +${tokensDelta} on ${diff.baseline.totalUsage?.totalTokens ?? 0}`);
  if (noise) {
    reasons.push(
      `run-to-run noise over ${noise.runs} sample(s) per case: turns ±${noise.turns}, time ±${noise.elapsedMs}ms${
        noise.tokens !== undefined ? `, tokens ±${noise.tokens}` : ""
      }`,
    );
  }

  return {
    verdict,
    reasons,
    passRateDelta,
    turnsDelta,
    elapsedMsDelta,
    ...(tokensDelta !== undefined ? { tokensDelta } : {}),
    costRegressed,
    ...(noise ? { noise } : {}),
  };
}

/** Verdict block for the human reviewer and CLI output. */
export function formatJudgement(j: EvalJudgement): string {
  return [`Verdict: ${j.verdict}`, ...j.reasons.map((r) => `  - ${r}`)].join("\n");
}
