import type { EventLog, PendingEffect } from "../log/event-log.js";
import type { LogEvent } from "../log/events.js";
import type { Message, Termination, TokenUsage, ToolCall, ToolResult } from "../types.js";

/**
 * What a host sees. The kernel does not change: the stream is assembled from
 * the event log (the single source of truth) plus the text deltas the loop
 * already emits through `onDelta`, which are the only thing the log does not
 * carry.
 */
export type HostEvent =
  | { type: "text_delta"; messageId: string; text: string }
  | { type: "tool_start"; call: ToolCall }
  | { type: "tool_end"; call: ToolCall; result: ToolResult }
  | { type: "usage"; usage: TokenUsage }
  | { type: "stopped"; term: Termination };

export type HostEventSink = (event: HostEvent) => void;

/**
 * Pure mapping from a log event to the host event it produces. `assistant` has
 * no event of its own — it closes the current message, which needs the delta
 * history, so the emitter handles it.
 */
export function hostEventFor(event: LogEvent): HostEvent | undefined {
  switch (event.type) {
    case "tool_intent":
      return { type: "tool_start", call: event.call };
    case "tool_settled":
      return { type: "tool_end", call: event.call, result: event.result };
    case "tool_error":
      return {
        type: "tool_end",
        call: event.call,
        result: { ok: false, output: event.error, truncated: false, error: event.error, effectId: event.effectId },
      };
    case "usage":
      return { type: "usage", usage: event.usage };
    case "termination":
      return { type: "stopped", term: event.term };
    default:
      return undefined;
  }
}

export interface TapOptions {
  /** Message id factory; one id per assistant message. Defaults to `msg_<n>`. */
  newMessageId?: () => string;
}

export interface HostStream {
  /** Drop-in replacement for the wrapped log; hand this to the loop. */
  readonly log: EventLog;
  /** Drop-in replacement for `LoopDeps.onDelta`. */
  readonly onDelta: (text: string) => void;
}

/**
 * Wrap a log so every appended event reaches `sink` as a host event, and pair
 * it with an `onDelta` that attributes text to the message it belongs to.
 *
 * Events are persisted before they are emitted: the log stays the source of
 * truth even when a host's sink throws, so a broken consumer cannot silently
 * drop an event from the replay.
 */
export function tapLog(log: EventLog, sink: HostEventSink, options: TapOptions = {}): HostStream {
  let counter = 0;
  const newMessageId = options.newMessageId ?? (() => `msg_${++counter}`);

  let messageId: string | undefined;
  let sawDelta = false;

  const emitDelta = (text: string): void => {
    if (text === "") return;
    messageId ??= newMessageId();
    sawDelta = true;
    sink({ type: "text_delta", messageId, text });
  };

  /** An `assistant` event ends the current message. */
  const closeMessage = (message: Message): void => {
    // No deltas this turn: the adapter cannot stream, or the model answered
    // with tool calls only. The log still has the whole text, so send it as
    // one delta and the host sees a complete block either way.
    if (!sawDelta) emitDelta(message.content);
    messageId = undefined;
    sawDelta = false;
  };

  const tapped: EventLog = {
    get events(): readonly LogEvent[] {
      return log.events;
    },
    append(event: LogEvent): void {
      log.append(event);
      if (event.type === "assistant") closeMessage(event.message);
      const mapped = hostEventFor(event);
      if (mapped) sink(mapped);
    },
    replayMessages(): Message[] {
      return log.replayMessages();
    },
    pendingEffects(): PendingEffect[] {
      return log.pendingEffects();
    },
  };

  return { log: tapped, onDelta: emitDelta };
}
