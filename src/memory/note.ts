import { randomUUID } from "node:crypto";
import type { Tool, ToolContext, ToolResult } from "../types.js";
import { MEMORY_TYPES, type MemoryType, type SemanticMemory } from "./types.js";
import { normalizeContent, hashContent, type SemanticMemoryStore } from "./semantic-store.js";
import { exactDuplicate, nearDuplicate } from "./dedupe.js";

/**
 * `memory_note` (design 14 §6.1, AU-73): the model can record a lesson from
 * the current session, but only as `unverified`. It can never write `active` —
 * that is Dream's job after a human gate (ADR-0010). Provenance is mandatory:
 * without a session id the write fails closed.
 */
export function makeMemoryNoteTool(store: SemanticMemoryStore): Tool {
  return {
    name: "memory_note",
    description:
      "Record an unverified note (lesson, technique, pitfall) from this session for later review. " +
      "Notes are not active memories and only appear in read_memory with status:\"all\".",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "The lesson, one self-contained sentence." },
        type: { type: "string", enum: [...MEMORY_TYPES] },
      },
      required: ["content"],
    },
    dangerLevel: 1,
    async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
      const parsed = (input ?? {}) as { content?: unknown; type?: unknown };
      if (typeof parsed.content !== "string" || parsed.content.trim() === "") {
        return { ok: false, output: "", truncated: false, error: "content must be a non-empty string" };
      }
      if (
        parsed.type !== undefined &&
        (typeof parsed.type !== "string" || !MEMORY_TYPES.includes(parsed.type as MemoryType))
      ) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: `type must be one of ${MEMORY_TYPES.join(", ")}`,
        };
      }
      if (!ctx.sessionId) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: "memory_note requires a session id for provenance (sessionId missing)",
        };
      }
      const type: MemoryType = (parsed.type as MemoryType | undefined) ?? "technique";
      const content = normalizeContent(parsed.content);

      const existing = exactDuplicate(store, content);
      if (existing) {
        return { ok: true, output: `already-known: [${existing.id}] ${existing.content}`, truncated: false };
      }
      const similar = nearDuplicate(store, content);
      const now = new Date().toISOString();
      const entry: SemanticMemory = {
        id: randomUUID(),
        type,
        content,
        status: similar ? "disputed" : "unverified",
        hash: hashContent(content),
        provenance: {
          sessionId: ctx.sessionId,
          ...(ctx.turn !== undefined ? { turn: ctx.turn } : {}),
        },
        source: `session:${ctx.sessionId}`,
        createdAt: now,
      };
      store.append(entry);
      return {
        ok: true,
        output: similar
          ? `noted [${entry.id}] as disputed (similar to [${similar.id}])`
          : `noted [${entry.id}] (unverified)`,
        truncated: false,
      };
    },
  };
}