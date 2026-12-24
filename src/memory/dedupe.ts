import type { SemanticMemory } from "./types.js";
import type { SemanticMemoryStore } from "./semantic-store.js";
import { hashContent } from "./semantic-store.js";

/**
 * Write-side duplicate detection (design 14 §6.3, AU-73): hash-equal memories
 * are rejected as already known; near-duplicates (Jaccard ≥ 0.8) land as
 * `disputed` so a human/Dream can review instead of both staying active.
 */

export const NEAR_DUPLICATE_THRESHOLD = 0.8;

/** An exact (hash-equal) memory that is still live (active or unverified). */
export function exactDuplicate(store: SemanticMemoryStore, content: string): SemanticMemory | undefined {
  const hash = hashContent(content);
  return store.memories.find(
    (memory) =>
      memory.hash === hash && (memory.status === "active" || memory.status === "unverified"),
  );
}

/** Words for Latin text, 2-grams for CJK runs; no external tokenizer. */
export function contentTokens(text: string): Set<string> {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();
  for (const word of lower.match(/[a-z0-9]+/g) ?? []) tokens.add(word);
  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) tokens.add(run);
    for (let i = 0; i + 1 < run.length; i++) tokens.add(run.slice(i, i + 2));
  }
  return tokens;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

export function similarity(a: string, b: string): number {
  return jaccard(contentTokens(a), contentTokens(b));
}

/** A live memory with different text but Jaccard similarity ≥ 0.8. */
export function nearDuplicate(store: SemanticMemoryStore, content: string): SemanticMemory | undefined {
  const hash = hashContent(content);
  const tokens = contentTokens(content);
  return store.memories.find(
    (memory) =>
      memory.status !== "superseded" &&
      memory.status !== "expired" &&
      memory.hash !== hash &&
      jaccard(tokens, contentTokens(memory.content)) >= NEAR_DUPLICATE_THRESHOLD,
  );
}