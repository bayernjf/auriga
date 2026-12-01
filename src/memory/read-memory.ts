import type { Tool, ToolResult } from "../types.js";
import type { SemanticMemory } from "./types.js";
import type { SemanticMemoryStore } from "./semantic-store.js";

/** How many memories read_memory returns at most per call. */
export const DEFAULT_MEMORY_LIMIT = 20;

/**
 * Keyword search over the semantic memory store. No query returns the most
 * recent entries; a query filters by case-insensitive substring on content.
 * Results are newest-first (the store is append-only, so later = newer).
 */
export function searchMemories(
  store: SemanticMemoryStore,
  query?: string,
  limit = DEFAULT_MEMORY_LIMIT,
): SemanticMemory[] {
  const newestFirst = [...store.memories].reverse();
  const q = query?.trim().toLowerCase();
  const filtered = q ? newestFirst.filter((m) => m.content.toLowerCase().includes(q)) : newestFirst;
  return filtered.slice(0, limit);
}

function formatMemories(memories: SemanticMemory[]): string {
  if (memories.length === 0) return "(no memories found)";
  return memories.map((m) => `- ${m.content} (${m.createdAt}, from ${m.source})`).join("\n");
}

/**
 * Progressive-disclosure retrieval for Dream-consolidated memories (ADR-0007
 * Semantic layer): a D0 read-only tool that returns matching memories on demand.
 * Memory content is not injected into the system prompt — the model pulls it via
 * this tool only when a task needs it.
 */
export function makeReadMemoryTool(store: SemanticMemoryStore): Tool {
  return {
    name: "read_memory",
    description: "Search previously consolidated semantic memories (lessons, techniques, pitfalls). Omit query to list recent memories.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
    dangerLevel: 0,
    async execute(input: unknown): Promise<ToolResult> {
      const query = (input as { query?: unknown } | null)?.query;
      if (query !== undefined && typeof query !== "string") {
        return { ok: false, output: "", truncated: false, error: "query must be a string" };
      }
      const found = searchMemories(store, query);
      return { ok: true, output: formatMemories(found), truncated: false };
    },
  };
}
