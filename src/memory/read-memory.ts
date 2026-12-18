import type { Tool, ToolResult } from "../types.js";
import type { SemanticMemory } from "./types.js";
import type { SemanticMemoryStore } from "./semantic-store.js";

/** How many memories read_memory returns at most per call. */
export const DEFAULT_MEMORY_LIMIT = 20;

export type MemoryStatusFilter = "active" | "all";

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
  const pool = status === "all" ? [...store.memories] : store.memories.filter((m) => m.status === "active");
  const newestFirst = pool.reverse();
  const q = query?.trim().toLowerCase();
  const filtered = q ? newestFirst.filter((m) => m.content.toLowerCase().includes(q)) : newestFirst;
  return filtered.slice(0, limit);
}

/** `logPath#eventIndex` when both exist, else whatever coordinate we have. */
function provenanceOf(memory: SemanticMemory): string {
  const { logPath, eventIndex } = memory.provenance;
  if (logPath && eventIndex !== undefined) return `${logPath}#${eventIndex}`;
  return logPath ?? (memory.source || "unknown");
}

function formatMemories(memories: SemanticMemory[]): string {
  if (memories.length === 0) return "(no memories found)";
  return memories
    .map((m) => {
      const when = (m.updatedAt ?? m.createdAt).slice(0, 10);
      return `- [${m.id}] ${m.type} · ${when} · ${m.content} (from ${provenanceOf(m)})`;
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
      'Search consolidated memories (lessons, techniques, pitfalls). Omit query to list recent ones. status:"all" includes superseded/disputed entries.',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        status: { type: "string", enum: ["active", "all"] },
      },
    },
    dangerLevel: 0,
    async execute(input: unknown): Promise<ToolResult> {
      const parsed = (input ?? {}) as { query?: unknown; status?: unknown };
      const { query, status } = parsed;
      if (query !== undefined && typeof query !== "string") {
        return { ok: false, output: "", truncated: false, error: "query must be a string" };
      }
      if (status !== undefined && status !== "active" && status !== "all") {
        return { ok: false, output: "", truncated: false, error: 'status must be "active" or "all"' };
      }
      const found = searchMemories(store, query, DEFAULT_MEMORY_LIMIT, status ?? "active");
      return { ok: true, output: formatMemories(found), truncated: false };
    },
  };
}