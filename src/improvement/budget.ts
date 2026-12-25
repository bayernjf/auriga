/**
 * Hard budget for the improvement loop itself (ADR-0008 gate: "budget is
 * capped"). Turns proxy token cost here, matching rsi.md's "turn/token cost"
 * framing; a tokenizer is not needed to enforce the stop. When a token ceiling
 * is configured, reported usage is enforced as well.
 */

export interface ImprovementBudget {
  /** Max eval runs (one run per case) before a hard stop. */
  maxRuns: number;
  /** Max turns allowed in a single run. */
  maxTurnsPerRun: number;
  /** Max accumulated wall-clock time across runs, in milliseconds. */
  maxTotalElapsedMs: number;
  /**
   * Max accumulated tokens across runs. Only runs that report usage count
   * towards it; a provider that reports nothing cannot be capped by tokens.
   */
  maxTotalTokens?: number;
}

export class BudgetExceeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceeded";
  }
}

export class BudgetTracker {
  private runs = 0;
  private elapsed = 0;
  private tokens = 0;
  private silent = 0;

  constructor(readonly budget: ImprovementBudget) {}

  get runsUsed(): number {
    return this.runs;
  }

  get elapsedMsUsed(): number {
    return this.elapsed;
  }

  /** Tokens reported so far; runs without usage contribute nothing. */
  get tokensUsed(): number {
    return this.tokens;
  }

  /** Runs that reported no usage, so a token ceiling could not see them. */
  get runsWithoutUsage(): number {
    return this.silent;
  }

  /**
   * Record one run; throws as soon as any budget dimension is exhausted.
   * `tokens` is the run's reported total, or undefined when the provider
   * reported no usage.
   */
  consume(turns: number, elapsedMs: number, tokens?: number): void {
    if (this.runs + 1 > this.budget.maxRuns) {
      throw new BudgetExceeded(`run budget exceeded (${this.budget.maxRuns})`);
    }
    if (turns > this.budget.maxTurnsPerRun) {
      throw new BudgetExceeded(`turn budget exceeded (${this.budget.maxTurnsPerRun})`);
    }
    this.runs += 1;
    this.elapsed += elapsedMs;
    if (this.elapsed > this.budget.maxTotalElapsedMs) {
      throw new BudgetExceeded(`time budget exceeded (${this.budget.maxTotalElapsedMs}ms)`);
    }
    if (tokens === undefined) {
      this.silent += 1;
      return;
    }
    this.tokens += tokens;
    if (this.budget.maxTotalTokens !== undefined && this.tokens > this.budget.maxTotalTokens) {
      throw new BudgetExceeded(`token budget exceeded (${this.budget.maxTotalTokens})`);
    }
  }
}

/** What one side of an A/B is about to spend, as far as it can be known up front. */
export interface BudgetPlan {
  /** Runs one side will execute: cases × samples. */
  runs: number;
  /** Turn cap the child processes are started with. */
  childMaxTurns: number;
  /** Upper bound on one side's wall clock: per-case timeouts summed over samples. */
  worstCaseMs?: number;
}

export interface BudgetPlanProblem {
  dimension: "runs" | "turns" | "time";
  /** A blocking problem makes the run impossible, not merely likely to stop early. */
  blocking: boolean;
  message: string;
}

/**
 * Review a plan against the budget before the first model call, so an
 * impossible A/B is refused instead of burning tokens until the hard stop.
 *
 * Runs and turns are exact: exceeding them is certain. Time is only an upper
 * bound, so a plan above the time budget is reported as a warning — a case
 * that finishes early is still worth running.
 */
export function reviewBudgetPlan(budget: ImprovementBudget, plan: BudgetPlan): BudgetPlanProblem[] {
  const problems: BudgetPlanProblem[] = [];
  if (plan.runs > budget.maxRuns) {
    problems.push({
      dimension: "runs",
      blocking: true,
      message: `one side needs ${plan.runs} runs but the run budget is ${budget.maxRuns}; raise --improve-budget-runs or shrink the eval set`,
    });
  }
  if (plan.childMaxTurns > budget.maxTurnsPerRun) {
    problems.push({
      dimension: "turns",
      blocking: true,
      message: `children start with --max-turns ${plan.childMaxTurns} but the per-run turn budget is ${budget.maxTurnsPerRun}; raise --improve-budget-turns or lower --max-turns`,
    });
  }
  if (plan.worstCaseMs !== undefined && plan.worstCaseMs > budget.maxTotalElapsedMs) {
    problems.push({
      dimension: "time",
      blocking: false,
      message: `worst-case wall clock for one side is ${plan.worstCaseMs}ms but the time budget is ${budget.maxTotalElapsedMs}ms; a slow side may stop early with the budget exhausted`,
    });
  }
  return problems;
}
