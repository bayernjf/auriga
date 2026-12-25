import type { Message, TokenUsage, Tool } from "../types.js";

/**
 * Audit row emitted when a fallback chain switches models (AU-90). The loop
 * drains these after every model call and appends them as `model_switch`
 * events, so the switch reason and failed-attempt usage stay in the session log.
 */
export interface ModelSwitchEvent {
  type: "model_switch";
  from: string;
  to: string;
  reason: string;
  usage?: TokenUsage;
}

export interface ModelAdapter {
  /**
   * Usage-report label for calls made through this adapter. Callers that are
   * not the main chat loop set it before calling and restore it afterwards, so
   * spend can be split by scenario (chat / dream / analysis) instead of all
   * landing under a hardcoded "chat".
   */
  feature?: string | undefined;
  generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message>;
  /**
   * Token usage of the most recent call, when the provider reported it. The
   * loop reads this right after each generate/generateStream and records it as
   * a `usage` event, so cost stops being a turns-only proxy.
   */
  readonly lastUsage?: TokenUsage | undefined;
  /** Model label that actually answered (or was last attempted), when known. */
  readonly lastModel?: string | undefined;
  /** Drain adapter audit rows (model switches) recorded since the last call. */
  drainAuditEvents?(): ModelSwitchEvent[];
  /**
   * Optional streaming variant: same final Message, but emits incremental text
   * deltas as they arrive. The loop only consumes the final Message; the CLI
   * uses onDelta for live output. Adapters without it fall back to generate.
   */
  generateStream?(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message>;
}
