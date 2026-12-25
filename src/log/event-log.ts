import type { Message, ToolCall } from "../types.js";
import type { LogEvent } from "./events.js";

export interface PendingEffect {
  call: ToolCall;
  effectId: string;
}

export interface EventLog {
  readonly events: readonly LogEvent[];
  append(event: LogEvent): void;
  /** Rebuild the model-facing message sequence from the log. */
  replayMessages(): Message[];
  /** Intent events whose effect has not settled (resume reconcile hook, M4). */
  pendingEffects(): PendingEffect[];
}

/**
 * Stamp a freshly recorded event with the time it enters the log. An event
 * that already carries `at` is kept as is, so nothing is ever re-dated.
 */
export function stampEvent(event: LogEvent, now: number = Date.now()): LogEvent {
  return event.at === undefined ? { ...event, at: now } : event;
}

/** In-memory append-only event log (persistence deferred to M4). */
export class InMemoryEventLog implements EventLog {
  private entries: LogEvent[] = [];

  get events(): readonly LogEvent[] {
    return this.entries;
  }

  append(event: LogEvent): void {
    this.entries.push(stampEvent(event));
  }

  /**
   * Put back an event that was already recorded (file load, compaction,
   * rotation). Never re-stamps: an old event must keep the time it happened,
   * or stay undated if the log predates time stamps.
   */
  appendRecorded(event: LogEvent): void {
    this.entries.push(event);
  }

  replayMessages(): Message[] {
    const out: Message[] = [];
    for (const e of this.entries) {
      switch (e.type) {
        case "goal":
        case "assistant":
        case "steering":
          out.push(e.message);
          break;
        case "tool_intent":
          // No message yet: the tool result arrives as settled/error.
          break;
        case "tool_settled":
          out.push({ role: "tool", toolCallId: e.call.id, content: e.result.output });
          break;
        case "tool_error":
          out.push({ role: "tool", toolCallId: e.call.id, content: e.error });
          break;
        case "verify": {
          const ok = e.exitCode === 0;
          const detail = e.stdout + (e.stderr ? `\n[stderr]\n${e.stderr}` : "");
          out.push({
            role: "system",
            content: `[verify] \`${e.command}\` ${ok ? "passed" : `failed (exit ${e.exitCode})`}.${detail ? `\n${detail}` : ""}`,
          });
          break;
        }
        case "diagnostics": {
          if (e.error) {
            out.push({ role: "system", content: `[diagnostics] ${e.path}: unavailable (${e.error})` });
            break;
          }
          if (e.diagnostics.length === 0) {
            out.push({
              role: "system",
              content: `[diagnostics] ${e.path}: ${e.timedOut ? "timed out waiting for diagnostics" : "no diagnostics"}.`,
            });
            break;
          }
          const errors = e.diagnostics.filter((d) => d.severity === "error").length;
          const warnings = e.diagnostics.filter((d) => d.severity === "warning").length;
          const lines = e.diagnostics.map(
            (d) => `  ${d.line}:${d.column} ${d.severity} ${d.message}${d.source ? ` (${d.source})` : ""}`,
          );
          const omitted = Math.max(0, e.total - e.diagnostics.length);
          const tail = omitted > 0 ? `\n… ${omitted} more diagnostic(s) omitted` : "";
          out.push({
            role: "system",
            content: `[diagnostics] ${e.path} (${e.server}): ${errors} error(s), ${warnings} warning(s)${e.timedOut ? ", timed out" : ""}\n${lines.join("\n")}${tail}`,
          });
          break;
        }
        case "compaction":
          out.push({ role: "system", content: `[compressed summary of ${e.compactedCount} earlier event(s)]\n${e.summary}` });
          break;
        case "usage":
        case "budget":
        case "model_call":
        case "model_switch":
        case "termination":
          break;
      }
    }
    return out;
  }

  pendingEffects(): PendingEffect[] {
    const settled = new Set<string>();
    for (const e of this.entries) {
      if (e.type === "tool_settled" || e.type === "tool_error") settled.add(e.effectId);
    }

    const out: PendingEffect[] = [];
    const seen = new Set<string>();
    for (const e of this.entries) {
      if (e.type === "tool_intent" && !settled.has(e.effectId) && !seen.has(e.effectId)) {
        out.push({ call: e.call, effectId: e.effectId });
        seen.add(e.effectId);
      }
    }
    return out;
  }
}

/**
 * Derive a compacted child log: replace the earliest events with a single
 * compaction summary, keeping the most recent `keepCount` events (Hermes-style
 * rotation, M5-1). The source log stays untouched.
 */
export function compactLog(log: EventLog, summary: string, keepCount: number): EventLog {
  const events = log.events;
  const cut = Math.max(0, events.length - keepCount);
  const child = new InMemoryEventLog();
  if (cut > 0) {
    child.append({ type: "compaction", summary, compactedCount: cut });
  }
  // Retained events keep the time they were recorded.
  for (const e of events.slice(cut)) child.appendRecorded(e);
  return child;
}
