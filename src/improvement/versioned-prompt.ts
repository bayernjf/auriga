/**
 * Versioned system prompt with one-command rollback (ADR-0008 gate: "rollback
 * executable"). Every apply/rollback appends a new version so the history stays
 * auditable; rollback restores an earlier prompt as a fresh version.
 */

export interface PromptVersion {
  version: number;
  prompt: string;
  /** Proposal that introduced this version; absent for baseline and rollbacks. */
  proposalId?: string;
  appliedAt: string;
}

export class VersionedPrompt {
  private versions: PromptVersion[];

  constructor(initial: string) {
    this.versions = [{ version: 1, prompt: initial, appliedAt: new Date(0).toISOString() }];
  }

  /** Rebuild a prompt from a persisted version list (prompt-store.ts). */
  static restore(versions: PromptVersion[]): VersionedPrompt {
    if (versions.length === 0) {
      throw new Error("cannot restore an empty prompt history");
    }
    const prompt = new VersionedPrompt("");
    prompt.versions = [...versions];
    return prompt;
  }

  current(): string {
    return this.versions[this.versions.length - 1]?.prompt ?? "";
  }

  history(): PromptVersion[] {
    return [...this.versions];
  }

  apply(prompt: string, proposalId?: string, now: Date = new Date()): number {
    const version = this.versions.length + 1;
    const rec: PromptVersion = { version, prompt, appliedAt: now.toISOString() };
    if (proposalId !== undefined) rec.proposalId = proposalId;
    this.versions.push(rec);
    return version;
  }

  rollback(version: number, now: Date = new Date()): number {
    const target = this.versions.find((v) => v.version === version);
    if (!target) throw new Error(`unknown prompt version: ${version}`);
    return this.apply(target.prompt, undefined, now);
  }
}
