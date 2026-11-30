import { describe, it, expect } from "vitest";
import { InMemoryEventLog } from "../src/log/event-log.js";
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
