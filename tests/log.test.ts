import { describe, it, expect } from "vitest";
import { InMemoryEventLog, compactLog } from "../src/log/event-log.js";
import type { ToolCall, ToolResult } from "../src/types.js";

const call: ToolCall = { id: "c1", name: "read_file", arguments: { path: "a.txt" } };
const result: ToolResult = { ok: true, output: "hello", truncated: false };

describe("InMemoryEventLog", () => {
  it("replays the model-facing message sequence", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "goal", message: { role: "user", content: "do it" } });
    log.append({ type: "assistant", message: { role: "assistant", content: "reading", toolCalls: [call] } });
    log.append({ type: "tool_intent", call, effectId: "e1" });
    log.append({ type: "tool_settled", call, effectId: "e1", result });

    expect(log.replayMessages()).toEqual([
      { role: "user", content: "do it" },
      { role: "assistant", content: "reading", toolCalls: [call] },
      { role: "tool", toolCallId: "c1", content: "hello" },
    ]);
  });

  it("replays tool_error as a tool message", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "tool_intent", call, effectId: "e1" });
    log.append({ type: "tool_error", call, effectId: "e1", error: "not executed" });

    expect(log.replayMessages()).toEqual([{ role: "tool", toolCallId: "c1", content: "not executed" }]);
  });

  it("excludes settled effects from pendingEffects", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "tool_intent", call, effectId: "e1" });
    log.append({ type: "tool_settled", call, effectId: "e1", result });
    log.append({ type: "tool_intent", call: { ...call, id: "c2" }, effectId: "e2" });

    expect(log.pendingEffects()).toEqual([
      { call: { id: "c2", name: "read_file", arguments: { path: "a.txt" } }, effectId: "e2" },
    ]);
  });

  it("treats tool_error as settled for pendingEffects", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "tool_intent", call, effectId: "e1" });
    log.append({ type: "tool_error", call, effectId: "e1", error: "boom" });

    expect(log.pendingEffects()).toEqual([]);
  });
});

describe("compactLog", () => {
  it("replaces early events with a compaction summary and keeps recent ones", () => {
    const log = new InMemoryEventLog();
    for (let i = 0; i < 6; i++) {
      log.append({ type: "goal", message: { role: "user", content: `m${i}` } });
    }
    const child = compactLog(log, "summary text", 2);
    expect(child.events).toHaveLength(3);
    expect(child.events[0]).toEqual({ type: "compaction", summary: "summary text", compactedCount: 4 });
    expect(log.events).toHaveLength(6); // source untouched
  });

  it("replays a compaction as a system summary message", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "goal", message: { role: "user", content: "old1" } });
    log.append({ type: "goal", message: { role: "user", content: "old2" } });
    log.append({ type: "goal", message: { role: "user", content: "recent" } });
    const child = compactLog(log, "sum", 1);
    expect(child.replayMessages()).toEqual([
      { role: "system", content: "[compressed summary of 2 earlier event(s)]\nsum" },
      { role: "user", content: "recent" },
    ]);
  });

  it("keeps everything when keepCount covers the log", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "goal", message: { role: "user", content: "a" } });
    const child = compactLog(log, "sum", 10);
    expect(child.events).toHaveLength(1);
    expect(child.events[0]?.type).toBe("goal");
  });
});
