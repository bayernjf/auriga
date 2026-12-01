import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Skill, SkillMeta } from "./types.js";

export class SkillLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillLoadError";
  }
}

/** Load one Skill from a directory containing SKILL.md. */
export async function loadSkill(dir: string): Promise<Skill> {
  const text = await readFile(join(dir, "SKILL.md"), "utf8");
  const { meta, body } = parseSkillMarkdown(text);
  return { name: meta.name, description: meta.description, dir, body };
}

/**
 * Parse SKILL.md: a YAML-ish frontmatter block (name/description only) followed
 * by the body. No YAML dependency is introduced (zero-runtime-dep constraint),
 * so only single-line `key: value` entries are supported.
 */
export function parseSkillMarkdown(text: string): { meta: SkillMeta; body: string } {
  const normalized = text.replace(/^\uFEFF/, "");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") {
    throw new SkillLoadError("SKILL.md must start with --- frontmatter");
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) throw new SkillLoadError("SKILL.md frontmatter is not closed");

  let name = "";
  let description = "";
  for (let i = 1; i < end; i++) {
    const line = lines[i] ?? "";
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = stripQuotes(line.slice(idx + 1).trim());
    if (key === "name") name = value;
    else if (key === "description") description = value;
  }
  if (!name) throw new SkillLoadError("SKILL.md frontmatter missing name");
  if (!description) throw new SkillLoadError("SKILL.md frontmatter missing description");

  const body = lines.slice(end + 1).join("\n").trim();
  return { meta: { name, description }, body };
}

export interface LoadSkillsResult {
  skills: Skill[];
  failures: { dir: string; error: string }[];
}

/**
 * Load multiple skill directories fail-closed: a broken skill is isolated and
 * reported, others keep loading (same semantic as registerPlugins).
 */
export async function loadSkills(dirs: string[]): Promise<LoadSkillsResult> {
  const skills: Skill[] = [];
  const failures: { dir: string; error: string }[] = [];
  for (const dir of dirs) {
    try {
      skills.push(await loadSkill(dir));
    } catch (e) {
      failures.push({ dir, error: (e as Error).message });
    }
  }
  return { skills, failures };
}

function stripQuotes(s: string): string {
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return s.slice(1, -1);
    }
  }
  return s;
}
