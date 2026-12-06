/**
 * `@` completion: type `@` and a path fragment, get the files of the workspace.
 *
 * Readline asks for a replacement of one span, so the candidates carry the `@`
 * back with them. One directory level per tab — a recursive walk of a large
 * repo on every keystroke is how completion gets a reputation for being slow.
 */

import { readdirSync } from "node:fs";
import { resolve } from "node:path";

export interface Entry {
  name: string;
  isDir: boolean;
}

/** Injected in tests; the CLI uses the filesystem. */
export type ListDir = (absoluteDir: string) => Entry[];

const listDirOnDisk: ListDir = (absoluteDir) =>
  readdirSync(absoluteDir, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    isDir: entry.isDirectory(),
  }));

/**
 * The `@fragment` ending the line, if the cursor is on one. Anything else —
 * prose, an email address mid-sentence, a finished argument — returns null and
 * leaves completion to whoever handles the rest of the line.
 */
export function atToken(line: string): string | null {
  const match = /(?:^|\s)(@[^\s]*)$/.exec(line);
  return match?.[1] ?? null;
}

export interface AtCompletion {
  /** Replacement candidates, each including the `@`. */
  hits: string[];
  /** The span the candidates replace. */
  replace: string;
}

export function completeAt(
  line: string,
  cwd: string,
  options: { listDir?: ListDir; limit?: number } = {},
): AtCompletion | null {
  const token = atToken(line);
  if (token === null) return null;
  const listDir = options.listDir ?? listDirOnDisk;
  const limit = options.limit ?? 50;

  const typed = token.slice(1);
  const slash = typed.lastIndexOf("/");
  const dirPart = slash === -1 ? "" : typed.slice(0, slash + 1);
  const namePart = slash === -1 ? typed : typed.slice(slash + 1);

  let entries: Entry[];
  try {
    entries = listDir(resolve(cwd, dirPart === "" ? "." : dirPart));
  } catch {
    // A directory that does not exist yet, or one we may not read: no options
    // is a better answer than an error in the middle of a prompt.
    return { hits: [], replace: token };
  }

  const showHidden = namePart.startsWith(".");
  const hits = entries
    .filter((entry) => entry.name.startsWith(namePart) && (showHidden || !entry.name.startsWith(".")))
    .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((entry) => `@${dirPart}${entry.name}${entry.isDir ? "/" : ""}`);

  return { hits, replace: token };
}
