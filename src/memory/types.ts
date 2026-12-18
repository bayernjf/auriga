/**
 * Memory data model v2 (design 14 §4). v1 files only carried
 * `{ id, content, source, createdAt }`; the loader fills the missing fields in
 * memory and never rewrites the file, so an old store keeps working untouched.
 */

export type MemoryType = "user" | "feedback" | "project" | "reference" | "technique";

export type MemoryStatus = "unverified" | "active" | "superseded" | "disputed" | "expired";

export interface MemoryProvenance {
  /** Session id the memory was distilled from. */
  sessionId?: string;
  /** Raw JSONL transcript; with eventIndex this is the one-handed evidence. */
  logPath?: string;
  /** Line in that transcript the quote came from. */
  eventIndex?: number;
  turn?: number;
  /** Original snippet, ≤200 chars, so a summary cannot drift from the source. */
  quote?: string;
}

/** A single consolidated, reusable memory entry (ADR-0007 Semantic layer). */
export interface SemanticMemory {
  id: string;
  type: MemoryType;
  /** The lesson, technique, pitfall, or pattern, in one self-contained sentence. */
  content: string;
  status: MemoryStatus;
  /** sha256(normalize(content)).slice(0, 16) — dedupe key. */
  hash: string;
  provenance: MemoryProvenance;
  confidence?: "low" | "medium" | "high";
  /** Ids this entry replaces. */
  supersedes?: string[];
  supersededBy?: string;
  /** v1 field kept for compatibility: same as provenance.logPath. */
  source: string;
  createdAt: string;
  updatedAt?: string;
}

/** What a v1 (or hand-written) JSONL line may look like before migration. */
export interface StoredMemoryLine extends Partial<SemanticMemory> {
  id?: string;
  content?: string;
  source?: string;
  createdAt?: string;
}

/** Declaration order doubles as the index-trim priority (design 14 §5.1). */
export const MEMORY_TYPES: readonly MemoryType[] = [
  "user",
  "feedback",
  "project",
  "reference",
  "technique",
];

export const MEMORY_STATUSES: readonly MemoryStatus[] = [
  "unverified",
  "active",
  "superseded",
  "disputed",
  "expired",
];