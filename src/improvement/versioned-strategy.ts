import type { ImprovementStrategy } from "./strategy.js";

/**
 * Versioned improvement strategy with one-command rollback, aligned with
 * VersionedPrompt (ADR-0008 gate: "rollback executable"). Every apply/rollback
 * appends a new version so the history stays auditable; rollback restores an
 * earlier strategy as a fresh version.
 */

export interface StrategyVersion {
  version: number;
  strategy: ImprovementStrategy;
  /** Proposal that introduced this version; absent for baseline and rollbacks. */
  proposalId?: string;
  appliedAt: string;
}

export class VersionedStrategy {
  private versions: StrategyVersion[];

  constructor(initial: ImprovementStrategy) {
    this.versions = [{ version: 1, strategy: initial, appliedAt: new Date(0).toISOString() }];
  }

  /** Rebuild a strategy from a persisted version list (strategy-store.ts). */
  static restore(versions: StrategyVersion[]): VersionedStrategy {
    const first = versions[0];
    if (!first) {
      throw new Error("cannot restore an empty strategy history");
    }
    const strategy = new VersionedStrategy(first.strategy);
    strategy.versions = [...versions];
    return strategy;
  }

  current(): ImprovementStrategy {
    const last = this.versions[this.versions.length - 1];
    if (!last) {
      throw new Error("strategy history is empty");
    }
    return last.strategy;
  }

  history(): StrategyVersion[] {
    return [...this.versions];
  }

  apply(strategy: ImprovementStrategy, proposalId?: string, now: Date = new Date()): number {
    const version = this.versions.length + 1;
    const rec: StrategyVersion = { version, strategy, appliedAt: now.toISOString() };
    if (proposalId !== undefined) rec.proposalId = proposalId;
    this.versions.push(rec);
    return version;
  }

  rollback(version: number, now: Date = new Date()): number {
    const target = this.versions.find((v) => v.version === version);
    if (!target) throw new Error(`unknown strategy version: ${version}`);
    return this.apply(target.strategy, undefined, now);
  }
}
