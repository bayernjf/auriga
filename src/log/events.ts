import type { Message, Termination, TokenUsage, ToolCall, ToolResult } from "../types.js";

/**
 * Append-only events that reconstruct the model-facing conversation (M3-1).
 * The log is the single source of truth; the loop becomes a stateless driver.
 */
export type LogEvent =
  | { type: "goal"; message: Message }
  | { type: "assistant"; message: Message }
  | { type: "steering"; message: Message }
  | { type: "tool_intent"; call: ToolCall; effectId: string }
  | { type: "tool_settled"; call: ToolCall; effectId: string; result: ToolResult }
  | { type: "tool_error"; call: ToolCall; effectId: string; error: string }
  | { type: "verify"; command: string; stdout: string; stderr: string; exitCode: number | null }
  | { type: "compaction"; summary: string; compactedCount: number; parent?: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "termination"; term: Termination };
