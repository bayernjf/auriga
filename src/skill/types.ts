/**
 * Skill: filesystem knowledge package (SKILL.md + optional instructions/scripts),
 * progressive disclosure per architecture §2.10. Layer 1 is metadata
 * (name + description), layer 2 is the full body loaded on demand.
 */
export interface SkillMeta {
  name: string;
  description: string;
  /** Optional package metadata (AU-88); older SKILL.md files omit these. */
  version?: string;
  source?: string;
  /** Declared permissions such as `shell`; scripts require `shell`. */
  permissions?: string[];
}

/** A loaded Skill: metadata + full body (layer 2) + its directory. */
export interface Skill extends SkillMeta {
  dir: string;
  body: string;
}
