import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { MEMORY_STATUSES, MEMORY_TYPES, type SemanticMemory, type StoredMemoryLine } from "./types.js";

/** Collapse whitespace so two spellings of the same lesson share a hash. */
export function normalizeContent(content: string): string {
  return content.trim().replace(/\s+/g, " ");
}

/** Dedupe key: stable across restarts, independent of the file path. */
export function hashContent(content: string): string {
  return createHash("sha256").update(normalizeContent(content)).digest("hex").slice(0, 16);
}

/**
 * Bring one JSONL line up to schema v2 in memory (design 14 §4). Missing
 * `type` becomes `technique`, missing `status` becomes `active`, a missing hash
 * is computed, and `source` doubles as `provenance.logPath`. The file on disk is
 * never rewritten here — a v1 store keeps working as-is.
 */
export function migrateMemory(raw: StoredMemoryLine, fallbackId?: string): SemanticMemory {
  const content = typeof raw.content === "string" ? raw.content : "";
  const hash = raw.hash ?? hashContent(content);
  const source = raw.source ?? raw.provenance?.logPath ?? "";
  const type = raw.type && MEMORY_TYPES.includes(raw.type) ? raw.type : "technique";
  const status = raw.status && MEMORY_STATUSES.includes(raw.status) ? raw.status : "active";
  const provenance = raw.provenance ?? (source ? { logPath: source } : {});
  const createdAt = raw.createdAt ?? new Date(0).toISOString();
  return {
    id: raw.id ?? fallbackId ?? `m_${hash}`,
    type,
    content,
    status,
    hash,
    provenance,
    ...(raw.confidence ? { confidence: raw.confidence } : {}),
    ...(raw.supersedes ? { supersedes: raw.supersedes } : {}),
    ...(raw.supersededBy ? { supersededBy: raw.supersededBy } : {}),
    source,
    createdAt,
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {}),
  };
}

/**
 * Append-only semantic memory store (ADR-0007). JSONL-backed: one memory per
 * line, the file is the durable source of truth. Dream writes here; the prompt
 * index and `read_memory` read here.
 */
export class SemanticMemoryStore {
  private filePath: string;
  private entries: SemanticMemory[];

  private constructor(path: string, entries: SemanticMemory[]) {
    this.filePath = path;
    this.entries = entries;
  }

  static create(path: string): SemanticMemoryStore {
    return new SemanticMemoryStore(path, []);
  }

  static load(path: string): SemanticMemoryStore {
    const entries: SemanticMemory[] = [];
    if (!existsSync(path)) return new SemanticMemoryStore(path, entries);

    const lines = readFileSync(path, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line) continue;
      let parsed: StoredMemoryLine;
      try {
        parsed = JSON.parse(line) as StoredMemoryLine;
      } catch (e) {
        throw new Error(`corrupt memory store at ${path}:${i + 1}: ${(e as Error).message}`);
      }
      entries.push(migrateMemory(parsed, `m_line${i + 1}`));
    }
    return new SemanticMemoryStore(path, entries);
  }

  get memories(): readonly SemanticMemory[] {
    return this.entries;
  }

  /** Absolute path of the backing JSONL file (snapshots live next to it). */
  get path(): string {
    return this.filePath;
  }

  /** Only `active` entries are eligible for the prompt index (design 14 §5.3). */
  get activeMemories(): readonly SemanticMemory[] {
    return this.entries.filter((entry) => entry.status === "active");
  }

  append(entry: SemanticMemory): void {
    this.entries.push(entry);
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`);
  }

  /**
   * Rewrite the whole store from an in-memory list (design 14 §8: only used by
   * `--apply` after a snapshot, so the prior state is always recoverable). This
   * is how a `supersede` marks the old entry `superseded` — JSONL is append-only
   * for normal writes, but a gated, snapshotted rewrite is the one sanctioned
   * in-place mutation.
   */
  rewrite(entries: SemanticMemory[]): void {
    this.entries = [...entries];
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, entries.length === 0 ? "" : `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
  }
}