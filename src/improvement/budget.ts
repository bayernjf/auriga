/**
 * Hard budget for the improvement loop itself (ADR-0008 gate: "budget is
 * capped"). Turns proxy token cost here, matching rsi.md's "turn/token cost"
 * framing; a tokenizer is not needed to enforce the stop.
 */

export interface ImprovementBudget {
  /** Max eval runs (one run per case) before a hard stop. */
  maxRuns: number;
  /** Max turns allowed in a single run. */
  maxTurnsPerRun: number;
  /** Max accumulated wall-clock time across runs, in milliseconds. */
  maxTotalElapsedMs: number;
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

  constructor(readonly budget: ImprovementBudget) {}

  get runsUsed(): number {
    return this.runs;
  }

  get elapsedMsUsed(): number {
    return this.elapsed;
  }

  /** Record one run; throws as soon as any budget dimension is exhausted. */
  consume(turns: number, elapsedMs: number): void {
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
  }
}
