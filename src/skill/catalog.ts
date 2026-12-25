import { loadSkills } from "./load.js";
import type { Skill } from "./types.js";

/**
 * Mutable Skill catalog for hot reload (AU-88). The `skills` array is updated
 * in place, so a plugin tool and assembler that captured the array reference
 * see reloaded definitions without rebuilding the runtime.
 */

export interface SkillLoadFailure {
  dir: string;
  error: string;
}

export interface SkillReloadResult {
  added: string[];
  removed: string[];
  changed: string[];
  failures: SkillLoadFailure[];
}

function signature(skill: Skill): string {
  return JSON.stringify([skill.name, skill.description, skill.version, skill.source, skill.permissions, skill.dir, skill.body]);
}

export class SkillCatalog {
  /** Shared mutable list; do not reassign, mutate in place via reload(). */
  readonly skills: Skill[] = [];
  failures: SkillLoadFailure[] = [];
  private readonly dirs: string[];

  constructor(dirs: readonly string[]) {
    this.dirs = [...dirs];
  }

  /** Re-read every directory from disk; first skill of a name wins (same priority as load). */
  async reload(): Promise<SkillReloadResult> {
    const previous = new Map(this.skills.map((skill) => [skill.name, signature(skill)]));
    const result = await loadSkills(this.dirs);
    const byName = new Map<string, Skill>();
    for (const skill of result.skills) {
      if (!byName.has(skill.name)) byName.set(skill.name, skill);
    }
    const next = [...byName.values()];
    const nextNames = new Set(next.map((skill) => skill.name));
    const added = next.filter((skill) => !previous.has(skill.name)).map((skill) => skill.name);
    const changed = next.filter((skill) => {
      const before = previous.get(skill.name);
      return before !== undefined && before !== signature(skill);
    }).map((skill) => skill.name);
    const removed = [...previous.keys()].filter((name) => !nextNames.has(name));
    this.skills.splice(0, this.skills.length, ...next);
    this.failures = result.failures;
    return { added, removed, changed, failures: result.failures };
  }

  list(): Skill[] {
    return this.skills;
  }

  get(name: string): Skill | undefined {
    return this.skills.find((skill) => skill.name === name);
  }
}