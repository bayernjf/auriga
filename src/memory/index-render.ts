/**
 * Memory index rendering (design 14 §5.1, AU-72). The index is what enters the
 * system prompt: one line per `active` memory, grouped by type, so the model
 * knows what memory exists before it decides to call `read_memory`.
 *
 * Pure function: same entries in, same string out — no clock, no I/O, so a
 * snapshot test can pin the exact bytes.
 */
import { Buffer } from "node:buffer";
import { MEMORY_TYPES, type MemoryType, type SemanticMemory } from "./types.js";
import { normalizeContent } from "./semantic-store.js";

export interface MemoryIndexOptions {
  /** Hard line budget, header and blank lines included. */
  maxLines?: number;
  /** Hard byte budget for the rendered block. */
  maxBytes?: number;
}

/** 120 lines / 8 KB: a terminal agent shares the prompt with tools and skills. */
export const DEFAULT_MEMORY_INDEX_LINES = 120;
export const DEFAULT_MEMORY_INDEX_BYTES = 8 * 1024;

/** Bytes held back so the "…另有 N 条" line still fits after trimming. */
const OVERFLOW_LINE_RESERVE = 64;

function day(iso: string | undefined): string {
  return iso && iso.length >= 10 ? iso.slice(0, 10) : "—";
}

/** Type priority first, then newest `updatedAt` — the trim order of §5.1. */
function compareForIndex(a: SemanticMemory, b: SemanticMemory): number {
  const pa = MEMORY_TYPES.indexOf(a.type);
  const pb = MEMORY_TYPES.indexOf(b.type);
  if (pa !== pb) return pa - pb;
  return (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt);
}

function renderItem(entry: SemanticMemory): string {
  return `- [${entry.id}] ${normalizeContent(entry.content)} (${day(entry.updatedAt ?? entry.createdAt)})`;
}

function renderGroup(type: MemoryType, entries: SemanticMemory[]): string[] {
  return [`## ${type} (${entries.length})`, "", ...entries.map(renderItem)];
}

/**
 * Render the prompt index for the `active` entries. Returns an empty string when
 * nothing is active, so the caller can skip the section entirely (an empty store
 * must add zero bytes to the prompt).
 */
export function renderMemoryIndex(
  entries: readonly SemanticMemory[],
  options: MemoryIndexOptions = {},
): string {
  const maxLines = options.maxLines ?? DEFAULT_MEMORY_INDEX_LINES;
  const maxBytes = options.maxBytes ?? DEFAULT_MEMORY_INDEX_BYTES;
  const active = entries.filter((entry) => entry.status === "active");
  if (active.length === 0) return "";

  const sorted = [...active].sort(compareForIndex);
  const latest = sorted.reduce((acc, entry) => {
    const stamp = entry.updatedAt ?? entry.createdAt;
    return stamp > acc ? stamp : acc;
  }, "");
  const header = `# Memory index · ${active.length} active · ${day(latest)}`;

  const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

  // Pass one: decide which entries fit. Group headings only get charged when a
  // new group starts, so the budget matches what pass two actually emits.
  const kept: SemanticMemory[] = [];
  let usedLines = 2; // header + the blank line after it
  let usedBytes = byteLength(`${header}\n\n`);
  let currentType: MemoryType | null = null;

  for (const entry of sorted) {
    const startsGroup = entry.type !== currentType;
    const heading = startsGroup ? `${entry.type} (${active.filter((e) => e.type === entry.type).length})` : "";
    // A new group costs heading + blank + item + the blank that closes it; a
    // continuing group costs the item only. One line is held back for the
    // "…另有 N 条" tail, which is why the cap is `maxLines - 1`.
    const addedLines = startsGroup ? 4 : 1;
    const addedBytes =
      byteLength(renderItem(entry)) + 1 + (startsGroup ? byteLength(`## ${heading}\n\n`) : 0);
    if (usedLines + addedLines > maxLines - 1 || usedBytes + addedBytes > maxBytes - OVERFLOW_LINE_RESERVE) break;
    kept.push(entry);
    usedLines += addedLines;
    usedBytes += addedBytes;
    currentType = entry.type;
  }

  if (kept.length === 0) {
    // Even one entry does not fit the budget: say how many exist instead of
    // emitting a half block that cannot be trusted.
    return `# Memory index · ${active.length} active, not inlined (budget too small) — use read_memory`;
  }

  const groups: MemoryType[] = [];
  for (const entry of kept) if (!groups.includes(entry.type)) groups.push(entry.type);
  const lines: string[] = [header, ""];
  for (const type of groups) {
    lines.push(...renderGroup(type, kept.filter((entry) => entry.type === type)), "");
  }

  const hidden = active.length - kept.length;
  if (hidden > 0) lines.push(`… 另有 ${hidden} 条，用 read_memory 搜索`);

  return lines.join("\n").trimEnd();
}