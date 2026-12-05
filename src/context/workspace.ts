import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Workspace context a session picks up without being told (design §10):
 * `AGENTS.md` files and the conventional skill directories.
 */

/** Total budget for the `AGENTS.md` text that goes into the system prompt. */
export const AGENTS_MD_LIMIT = 32 * 1024;

export interface AgentsMd {
  /** Concatenated text, nearest directory last; empty when nothing was found. */
  text: string;
  /** The files that contributed, in the order they were concatenated. */
  sources: string[];
  /** Files dropped from the front to stay under the limit. */
  omitted: string[];
  /** True when a single file had to be cut to fit. */
  truncated: boolean;
}

/** The nearest ancestor of `cwd` (itself included) that holds a `.git`. */
export function gitRoot(cwd: string): string | undefined {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Directories whose `AGENTS.md` counts, from the git root down to `cwd`. The
 * nearest one comes last and therefore wins. Outside a repository only `cwd`
 * is consulted.
 */
export function agentsMdDirs(cwd: string): string[] {
  const start = resolve(cwd);
  const root = gitRoot(start);
  if (root === undefined) return [start];
  const dirs: string[] = [];
  let dir = start;
  for (;;) {
    dirs.push(dir);
    if (dir === root) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs.reverse();
}

function sizeOf(sections: readonly { text: string }[]): number {
  return sections.reduce((total, section) => total + Buffer.byteLength(section.text) + 2, 0);
}

/**
 * Collect `AGENTS.md` for a workspace: the user's own file first, then one per
 * directory from the git root down to `cwd`. Over the limit, the earliest
 * (least specific) files are dropped and named in the text so the model knows
 * something is missing.
 */
export async function collectAgentsMd(cwd: string, home: string = homedir()): Promise<AgentsMd> {
  const files = [
    join(home, ".auriga", "AGENTS.md"),
    ...agentsMdDirs(cwd).map((dir) => join(dir, "AGENTS.md")),
  ];
  const sections: { path: string; text: string }[] = [];
  for (const file of files) {
    try {
      const text = (await readFile(file, "utf8")).trim();
      if (text) sections.push({ path: file, text });
    } catch {
      // A level without AGENTS.md is the normal case, not an error.
    }
  }

  const omitted: string[] = [];
  let kept = sections;
  while (kept.length > 1 && sizeOf(kept) > AGENTS_MD_LIMIT) {
    omitted.push(kept[0]!.path);
    kept = kept.slice(1);
  }

  let truncated = false;
  let body = kept.map((section) => section.text).join("\n\n");
  if (sizeOf(kept) > AGENTS_MD_LIMIT) {
    // One file alone is over budget: cut its head, keep the tail (the part
    // nearest the working directory), and say so.
    const buffer = Buffer.from(body, "utf8");
    const cut = buffer.length - AGENTS_MD_LIMIT;
    const newline = buffer.indexOf(0x0a, cut);
    body = buffer.subarray(newline === -1 ? cut : newline + 1).toString("utf8");
    truncated = true;
  }

  const notes: string[] = [];
  if (omitted.length > 0) {
    notes.push(`[auriga] omitted ${omitted.length} earlier AGENTS.md file(s) to stay under 32 KB: ${omitted.join(", ")}`);
  }
  if (truncated) notes.push("[auriga] the beginning of AGENTS.md was cut to stay under 32 KB");

  return {
    text: [...notes, body].filter((part) => part.length > 0).join("\n\n"),
    sources: kept.map((section) => section.path),
    omitted,
    truncated,
  };
}

export interface SkillDirs {
  /** `<git root>/.agents/skills/*`, sorted by directory name. */
  project: string[];
  /** `~/.agents/skills/*`, sorted by directory name. */
  user: string[];
}

/**
 * The conventional skill locations (design §10): `.agents/skills` in the
 * repository and in the user's home. Only directories that hold a `SKILL.md`
 * are returned; a directory that cannot be read is simply not there.
 */
export async function discoverSkillDirs(cwd: string, home: string = homedir()): Promise<SkillDirs> {
  const root = gitRoot(cwd);
  return {
    project: root === undefined ? [] : await skillDirsIn(join(root, ".agents", "skills")),
    user: await skillDirsIn(join(home, ".agents", "skills")),
  };
}

async function skillDirsIn(base: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    // Skills are often symlinked into place, so the type of the link says
    // nothing; the SKILL.md behind it does.
    const dir = join(base, entry.name);
    try {
      await stat(join(dir, "SKILL.md"));
      dirs.push(dir);
    } catch {
      // Not a skill directory.
    }
  }
  return dirs;
}
