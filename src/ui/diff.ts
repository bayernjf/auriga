import type { Theme } from "./theme.js";

/**
 * Line diff for the write_file card. A terminal wants a few coloured hunks, not
 * a patch file: context is dimmed, additions and removals are coloured, and the
 * whole thing is capped so a rewritten 2 000-line file cannot bury the session.
 */

export interface DiffOptions {
  /** Unchanged lines kept around each change (default 2). */
  context?: number;
  /** Maximum rendered lines, footer included (default 24). */
  maxLines?: number;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

export interface RenderedDiff {
  text: string;
  added: number;
  removed: number;
  /** True when lines were dropped to stay under `maxLines`. */
  truncated: boolean;
}

/** Above this many cells the LCS table is not worth building; treat it as a rewrite. */
const MAX_CELLS = 4_000_000;

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  // A trailing newline ends the last line; it is not an empty line of its own.
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Longest-common-subsequence diff over lines. Small inputs get the exact table;
 * anything larger falls back to "everything removed, everything added", which is
 * honest for a whole-file rewrite and costs nothing.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return b.map((text) => ({ kind: "add" as const, text }));
  if (b.length === 0) return a.map((text) => ({ kind: "del" as const, text }));
  if (a.length * b.length > MAX_CELLS) {
    return [...a.map((text) => ({ kind: "del" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))];
  }

  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      out.push({ kind: "del", text: a[i]! });
      i++;
    } else {
      out.push({ kind: "add", text: b[j]! });
      j++;
    }
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++]! });
  while (j < b.length) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** Keep `context` unchanged lines around each change and mark the gaps between hunks. */
function hunks(lines: DiffLine[], context: number): Array<DiffLine | "gap"> {
  const keep = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k++) keep.add(k);
  });
  const out: Array<DiffLine | "gap"> = [];
  let previous = -1;
  for (const index of [...keep].sort((x, y) => x - y)) {
    if (previous !== -1 && index > previous + 1) out.push("gap");
    out.push(lines[index]!);
    previous = index;
  }
  return out;
}

export function renderDiff(before: string, after: string, theme: Theme, options: DiffOptions = {}): RenderedDiff {
  const { style, symbols } = theme;
  const context = options.context ?? 2;
  const maxLines = options.maxLines ?? 24;
  const lines = diffLines(before, after);
  const added = lines.filter((l) => l.kind === "add").length;
  const removed = lines.filter((l) => l.kind === "del").length;

  if (added === 0 && removed === 0) return { text: "", added, removed, truncated: false };

  const selected = hunks(lines, context);
  const rendered: string[] = [];
  let truncated = false;
  for (const entry of selected) {
    if (rendered.length >= maxLines - 1) {
      truncated = true;
      break;
    }
    if (entry === "gap") {
      rendered.push(style.dim(`  ${symbols.ellipsis}`));
      continue;
    }
    const marker = entry.kind === "add" ? "+" : entry.kind === "del" ? "-" : " ";
    const body = `${marker} ${entry.text}`;
    rendered.push(entry.kind === "add" ? style.added(body) : entry.kind === "del" ? style.removed(body) : style.dim(body));
  }
  if (truncated) {
    const left = selected.length - rendered.length;
    rendered.push(style.dim(`  ${symbols.ellipsis} ${left} more line(s)`));
  }
  return { text: rendered.join("\n"), added, removed, truncated };
}
