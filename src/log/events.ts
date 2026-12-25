import type { Message, Termination, TokenUsage, ToolCall, ToolResult } from "../types.js";
import type { LspDiagnosticItem } from "../lsp/types.js";

/** Fields every event may carry. `at` is absent in logs written before time stamps existed. */
interface EventMeta {
  /** Wall-clock time the event entered the log, in ms since the epoch. */
  at?: number;
  /** Hash chain (AU-87): the previous line's `hash`, or GENESIS_HASH for the first chained line. */
  prevHash?: string;
  /** SHA-256 over `prevHash` and this event's canonical body; see `log/hash-chain.ts`. */
  hash?: string;
}

/**
 * Append-only events that reconstruct the model-facing conversation (M3-1).
 * The log is the single source of truth; the loop becomes a stateless driver.
 */
export type LogEvent = EventMeta &
  (
    | { type: "goal"; message: Message }
    | { type: "assistant"; message: Message }
    | { type: "steering"; message: Message }
    | { type: "tool_intent"; call: ToolCall; effectId: string }
    | { type: "tool_settled"; call: ToolCall; effectId: string; result: ToolResult }
    | { type: "tool_error"; call: ToolCall; effectId: string; error: string }
    | { type: "verify"; command: string; stdout: string; stderr: string; exitCode: number | null }
    | {
        /** Post-edit LSP diagnostics (design 18 §6 AU-86); never changes tool results. */
        type: "diagnostics";
        path: string;
        server: string;
        diagnostics: LspDiagnosticItem[];
        /** Total diagnostics before the per-event display cap. */
        total: number;
        timedOut?: boolean;
        error?: string;
      }
    | { type: "compaction"; summary: string; compactedCount: number; parent?: string }
    | { type: "usage"; usage: TokenUsage; model?: string }
    | {
        /** Fallback chain switched models (AU-90); audit row, never replayed. */
        type: "model_switch";
        from: string;
        to: string;
        reason: string;
        /** Usage reported by the failed attempt, when the provider returned any. */
        usage?: TokenUsage;
      }
    | {
        /**
         * Pre-request context budget decision (design 16 §2). `actual` is
         * appended after the response for calibration replay.
         */
        type: "budget";
        estimated: number;
        actual?: number;
        available: number;
        action: "none" | "trim-tools" | "drop-turns" | "compress" | "abort";
        droppedMessages: number;
        droppedChars: number;
        factor?: number;
      }
    | {
        /** Diagnostics for one model request; never replayed into the conversation. */
        type: "model_call";
        elapsedMs: number;
        /** Approximate size of the request payload: messages plus tool schemas. */
        requestBytes: number;
        ok: boolean;
        /** Model that answered (or was last attempted), when the adapter knows. */
        model?: string;
        /** Flattened error, when the request failed. */
        error?: string;
      }
    | { type: "termination"; term: Termination }
  );
