/**
 * Versioned selection of a custom improvement pipeline module, aligned with
 * VersionedStrategy: every apply/rollback appends a version so history is
 * auditable, and an undefined module path means the built-in
 * DefaultImprovementPipeline.
 */
export interface PipelineVersion {
  version: number;
  modulePath?: string;
  /** Proposal that introduced this version; absent for baseline and rollbacks. */
  proposalId?: string;
  appliedAt: string;
}

export class VersionedPipeline {
  private versions: PipelineVersion[];

  constructor(initial?: string) {
    const base: PipelineVersion = { version: 1, appliedAt: new Date(0).toISOString() };
    if (initial !== undefined) base.modulePath = initial;
    this.versions = [base];
  }

  static restore(versions: PipelineVersion[]): VersionedPipeline {
    const first = versions[0];
    if (!first) throw new Error("cannot restore an empty pipeline history");
    const pipeline = new VersionedPipeline(first.modulePath);
    pipeline.versions = [...versions];
    return pipeline;
  }

  /** Module path of the selected pipeline; undefined means the built-in flow. */
  current(): string | undefined {
    const last = this.versions[this.versions.length - 1];
    if (!last) throw new Error("pipeline history is empty");
    return last.modulePath;
  }

  history(): PipelineVersion[] {
    return [...this.versions];
  }

  apply(modulePath: string | undefined, proposalId?: string, now: Date = new Date()): number {
    if (modulePath !== undefined && modulePath.trim() === "") {
      throw new Error("pipeline module path must be a non-empty string");
    }
    const version = this.versions.length + 1;
    const rec: PipelineVersion = { version, appliedAt: now.toISOString() };
    if (modulePath !== undefined) rec.modulePath = modulePath;
    if (proposalId !== undefined) rec.proposalId = proposalId;
    this.versions.push(rec);
    return version;
  }

  rollback(version: number, now: Date = new Date()): number {
    const target = this.versions.find((v) => v.version === version);
    if (!target) throw new Error(`unknown pipeline version: ${version}`);
    return this.apply(target.modulePath, undefined, now);
  }
}
