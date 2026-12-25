import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Skill } from "./types.js";

/**
 * Skill package resources (AU-88): `scripts/`, `references/` and `assets/`
 * under the skill directory. Every path is resolved against the skill's real
 * directory and must stay inside it; symlinks are not followed.
 */

export const SKILL_RESOURCE_DIRS = ["scripts", "references", "assets"] as const;

function skillRoot(skill: Skill): string {
  try {
    return realpathSync(skill.dir);
  } catch {
    return resolve(skill.dir);
  }
}

export interface ResolveSkillResourceOptions {
  /** Only allow files under this subdirectory (`scripts`, `references`, `assets`). */
  subdir?: string;
}

/** Resolve a skill resource to its absolute path; throws on traversal or symlinks. */
export function resolveSkillResource(skill: Skill, relPath: string, options: ResolveSkillResourceOptions = {}): string {
  if (typeof relPath !== "string" || relPath.trim() === "" || relPath.includes("\0")) {
    throw new Error("invalid skill resource path");
  }
  const normalized = relPath.replace(/\\/g, "/");
  if (isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`skill resource path must be relative: ${relPath}`);
  }
  const segments = normalized.split("/").filter((part) => part !== "" && part !== ".");
  if (segments.length === 0 || segments.some((part) => part === "..")) {
    throw new Error(`skill resource path escapes the skill directory: ${relPath}`);
  }
  const first = segments[0]!;
  if (options.subdir !== undefined) {
    if (first !== options.subdir) {
      throw new Error(`skill resource must be inside ${options.subdir}/: ${relPath}`);
    }
  } else if (!(SKILL_RESOURCE_DIRS as readonly string[]).includes(first)) {
    throw new Error(`skill resource must be inside scripts/, references/ or assets/: ${relPath}`);
  }
  const root = skillRoot(skill);
  const abs = resolve(root, ...segments);
  const rel = relative(root, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`skill resource path escapes the skill directory: ${relPath}`);
  }
  let linkStat;
  try {
    linkStat = lstatSync(abs);
  } catch {
    throw new Error(`skill resource not found: ${relPath}`);
  }
  if (linkStat.isSymbolicLink()) throw new Error(`skill resource must not be a symlink: ${relPath}`);
  let real: string;
  try {
    real = realpathSync(abs);
  } catch {
    throw new Error(`skill resource not found: ${relPath}`);
  }
  if (real !== abs && !real.startsWith(root + sep)) {
    throw new Error(`skill resource path escapes the skill directory: ${relPath}`);
  }
  const stat = statSync(real);
  if (!stat.isFile()) throw new Error(`skill resource is not a file: ${relPath}`);
  return real;
}

/** Read one skill resource as UTF-8 text. */
export function readSkillResource(skill: Skill, relPath: string, options: ResolveSkillResourceOptions = {}): string {
  return readFileSync(resolveSkillResource(skill, relPath, options), "utf8");
}

/** Relative paths of files under scripts/, references/ and assets/ (sorted, symlinks skipped). */
export function listSkillResources(skill: Skill): string[] {
  const root = skillRoot(skill);
  const out: string[] = [];
  const walk = (dir: string, relDir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const abs = join(dir, entry.name);
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) walk(abs, rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  for (const dir of SKILL_RESOURCE_DIRS) {
    let st;
    try {
      st = lstatSync(join(root, dir));
    } catch {
      continue;
    }
    if (st.isDirectory() && !st.isSymbolicLink()) walk(join(root, dir), dir);
  }
  return out;
}