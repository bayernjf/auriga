import type { Tool, ToolResult } from "../types.js";
import { MEMORY_STATUSES, MEMORY_TYPES, type MemoryStatus, type MemoryType, type SemanticMemory } from "./types.js";
import type { SemanticMemoryStore } from "./semantic-store.js";

/** How many memories read_memory returns at most per call. */
export const DEFAULT_MEMORY_LIMIT = 20;

export type MemoryStatusFilter = "active" | "all" | MemoryStatus;

/**
 * Keyword search over the semantic memory store. No query returns the most
 * recent entries; a query filters by case-insensitive substring on content.
 * Results are newest-first (the store is append-only, so later = newer).
 *
 * Only `active` entries are returned by default: a `superseded` or `disputed`
 * lesson is not something the model should act on (design 14 §5.3). `status:
 * "all"` is for auditing, not for normal use.
 */
export function searchMemories(
  store: SemanticMemoryStore,
  query?: string,
  limit = DEFAULT_MEMORY_LIMIT,
  status: MemoryStatusFilter = "active",
): SemanticMemory[] {
  const pool = status === "all" ? [...store.memories] : store.memories.filter((m) => m.status === status);
  const newestFirst = pool.reverse();
  const q = query?.trim().toLowerCase();
  const filtered = q ? newestFirst.filter((m) => m.content.toLowerCase().includes(q)) : newestFirst;
  return filtered.slice(0, limit);
}

export interface MemoryQueryOptions {
  query?: string;
  type?: MemoryType;
  status?: MemoryStatusFilter;
  /** Exact id lookup; with `history` returns the version chain around it. */
  id?: string;
  limit?: number;
  history?: boolean;
}

/** Follow `supersedes` / `supersededBy` from `id` and return the chain. */
function historyOf(store: SemanticMemoryStore, id: string): SemanticMemory[] {
  const byId = new Map(store.memories.map((memory) => [memory.id, memory]));
  const start = byId.get(id);
  if (!start) return [];
  const ids = new Set<string>([id]);
  let current = start;
  while (current.supersededBy && byId.has(current.supersededBy) && !ids.has(current.supersededBy)) {
    ids.add(current.supersededBy);
    current = byId.get(current.supersededBy)!;
  }
  const queue = [...(start.supersedes ?? [])];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (ids.has(next) || !byId.has(next)) continue;
    ids.add(next);
    const entry = byId.get(next)!;
    queue.push(...(entry.supersedes ?? []));
  }
  return store.memories
    .filter((memory) => ids.has(memory.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Structured read used by `read_memory` (design 14 §5.2). */
export function queryMemories(store: SemanticMemoryStore, options: MemoryQueryOptions = {}): SemanticMemory[] {
  const status = options.status ?? "active";
  if (options.id !== undefined) {
    if (options.history) return historyOf(store, options.id);
    const hit = store.memories.find((memory) => memory.id === options.id);
    if (!hit) return [];
    if (status !== "all" && hit.status !== status) return [];
    return [hit];
  }
  const pool = [...store.memories];
  const newestFirst = pool.reverse();
  const q = options.query?.trim().toLowerCase();
  const limit = options.limit ?? DEFAULT_MEMORY_LIMIT;
  return newestFirst
    .filter((memory) => status === "all" || memory.status === status)
    .filter((memory) => options.type === undefined || memory.type === options.type)
    .filter((memory) => q === undefined || memory.content.toLowerCase().includes(q))
    .slice(0, limit);
}

/** `logPath#eventIndex` when both exist, else whatever coordinate we have. */
function provenanceOf(memory: SemanticMemory): string {
  const { logPath, eventIndex, sessionId, turn } = memory.provenance;
  if (logPath && eventIndex !== undefined) return `${logPath}#${eventIndex}`;
  if (logPath) return logPath;
  if (sessionId) return turn !== undefined ? `session:${sessionId}#turn${turn}` : `session:${sessionId}`;
  return memory.source || "unknown";
}

function formatMemories(memories: SemanticMemory[]): string {
  if (memories.length === 0) return "(no memories found)";
  return memories
    .map((m) => {
      const when = (m.updatedAt ?? m.createdAt).slice(0, 10);
      const status = m.status === "active" ? "" : ` (${m.status})`;
      return `- [${m.id}] ${m.type}${status} · ${when} · ${m.content} (from ${provenanceOf(m)})`;
    })
    .join("\n");
}

/**
 * Progressive-disclosure retrieval for Dream-consolidated memories (ADR-0007
 * Semantic layer): a D0 read-only tool that returns matching memories on demand.
 * The system prompt carries only the index (design 14 §5.1); the full text is
 * pulled here when a task needs it.
 */
export function makeReadMemoryTool(store: SemanticMemoryStore): Tool {
  return {
    name: "read_memory",
    description:
      "Search consolidated memories (lessons, techniques, pitfalls). Omit query to list recent ones. " +
      'Filters: type, status ("active" default, "all" includes unverified/disputed/superseded), id, history, limit.',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: [...MEMORY_TYPES] },
        status: { type: "string", enum: ["active", "all", ...MEMORY_STATUSES] },
        id: { type: "string" },
        limit: { type: "integer", minimum: 1 },
        history: { type: "boolean" },
      },
    },
    dangerLevel: 0,
    async execute(input: unknown): Promise<ToolResult> {
      const parsed = (input ?? {}) as {
        query?: unknown;
        type?: unknown;
        status?: unknown;
        id?: unknown;
        limit?: unknown;
        history?: unknown;
      };
      const { query, type, status, id, limit, history } = parsed;
      if (query !== undefined && typeof query !== "string") {
        return { ok: false, output: "", truncated: false, error: "query must be a string" };
      }
      if (type !== undefined && (typeof type !== "string" || !MEMORY_TYPES.includes(type as MemoryType))) {
        return { ok: false, output: "", truncated: false, error: `type must be one of ${MEMORY_TYPES.join(", ")}` };
      }
      if (
        status !== undefined &&
        status !== "all" &&
        (typeof status !== "string" || !MEMORY_STATUSES.includes(status as MemoryStatus))
      ) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: `status must be "all" or one of ${MEMORY_STATUSES.join(", ")}`,
        };
      }
      if (id !== undefined && typeof id !== "string") {
        return { ok: false, output: "", truncated: false, error: "id must be a string" };
      }
      if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1)) {
        return { ok: false, output: "", truncated: false, error: "limit must be a positive integer" };
      }
      if (history !== undefined && typeof history !== "boolean") {
        return { ok: false, output: "", truncated: false, error: "history must be a boolean" };
      }
      const found = queryMemories(store, {
        ...(query !== undefined ? { query } : {}),
        ...(type !== undefined ? { type: type as MemoryType } : {}),
        ...(status !== undefined ? { status: status as MemoryStatusFilter } : {}),
        ...(id !== undefined ? { id } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(history !== undefined ? { history } : {}),
      });
      return { ok: true, output: formatMemories(found), truncated: false };
    },
  };
}