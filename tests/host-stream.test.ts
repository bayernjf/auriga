import { describe, expect, it } from "vitest";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { hostEventFor, tapLog, type HostEvent } from "../src/host/stream.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { FullReplayAssembler } from "../src/session.js";
import { MockAdapter } from "../src/model/mock.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { LogEvent } from "../src/log/events.js";
import type { Message, Tool, ToolCall, ToolResult } from "../src/types.js";

const call: ToolCall = { id: "c1", name: "run_shell", arguments: { command: "pwd" } };
const okResult: ToolResult = { ok: true, output: "/tmp", truncated: false, effectId: "e1" };

function collect(): { events: HostEvent[]; sink: (e: HostEvent) => void } {
  const events: HostEvent[] = [];
  return { events, sink: (e) => events.push(e) };
}

describe("hostEventFor", () => {
  it("maps tool_intent to tool_start", () => {
    expect(hostEventFor({ type: "tool_intent", call, effectId: "e1" })).toEqual({ type: "tool_start", call });
  });

  it("maps tool_settled to tool_end with the settled result", () => {
    expect(hostEventFor({ type: "tool_settled", call, effectId: "e1", result: okResult })).toEqual({
      type: "tool_end",
      call,
      result: okResult,
    });
  });

  it("maps tool_error to a failed tool_end", () => {
    const mapped = hostEventFor({ type: "tool_error", call, effectId: "e1", error: "boom" });
    expect(mapped).toMatchObject({ type: "tool_end", call });
    expect(mapped && mapped.type === "tool_end" ? mapped.result : undefined).toMatchObject({
      ok: false,
      output: "boom",
      error: "boom",
      effectId: "e1",
    });
  });

  it("maps usage and termination", () => {
    const usage = { promptTokens: 1, completionTokens: 2, totalTokens: 3 };
    expect(hostEventFor({ type: "usage", usage })).toEqual({ type: "usage", usage });
    const term = { reason: "completed" as const, turns: 1, lastOutput: "Done." };
    expect(hostEventFor({ type: "termination", term })).toEqual({ type: "stopped", term });
  });

  it("produces nothing for the events a host does not care about", () => {
    const ignored: LogEvent[] = [
      { type: "goal", message: { role: "user", content: "hi" } },
      { type: "assistant", message: { role: "assistant", content: "hi" } },
      { type: "steering", message: { role: "user", content: "more" } },
      { type: "verify", command: "npm test", stdout: "", stderr: "", exitCode: 0 },
      { type: "compaction", summary: "s", compactedCount: 3 },
      { type: "model_call", elapsedMs: 5, requestBytes: 10, ok: true },
    ];
    for (const event of ignored) expect(hostEventFor(event)).toBeUndefined();
  });
});

describe("tapLog", () => {
  it("emits host events for what the log records, and keeps the log intact", () => {
    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log } = tapLog(inner, sink);

    log.append({ type: "tool_intent", call, effectId: "e1" });
    log.append({ type: "tool_settled", call, effectId: "e1", result: okResult });
    log.append({ type: "usage", usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } });
    log.append({ type: "termination", term: { reason: "completed", turns: 1, lastOutput: "Done." } });

    expect(events.map((e) => e.type)).toEqual(["tool_start", "tool_end", "usage", "stopped"]);
    expect(inner.events).toHaveLength(4);
    expect(log.events).toBe(inner.events);
    expect(log.replayMessages()).toEqual(inner.replayMessages());
    expect(log.pendingEffects()).toEqual([]);
  });

  it("attributes deltas to one message and closes it on the assistant event", () => {
    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log, onDelta } = tapLog(inner, sink);

    onDelta("Hel");
    onDelta("lo");
    log.append({ type: "assistant", message: { role: "assistant", content: "Hello" } });
    onDelta("Bye");
    log.append({ type: "assistant", message: { role: "assistant", content: "Bye" } });

    expect(events).toEqual([
      { type: "text_delta", messageId: "msg_1", text: "Hel" },
      { type: "text_delta", messageId: "msg_1", text: "lo" },
      { type: "text_delta", messageId: "msg_2", text: "Bye" },
    ]);
  });

  it("sends the whole text as one delta when nothing streamed", () => {
    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log } = tapLog(inner, sink);

    log.append({ type: "assistant", message: { role: "assistant", content: "whole text" } });

    expect(events).toEqual([{ type: "text_delta", messageId: "msg_1", text: "whole text" }]);
  });

  it("stays silent for a turn that only carried tool calls", () => {
    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log } = tapLog(inner, sink);

    log.append({ type: "assistant", message: { role: "assistant", content: "", toolCalls: [call] } });

    expect(events).toEqual([]);
  });

  it("uses the supplied message id factory", () => {
    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log, onDelta } = tapLog(inner, sink, { newMessageId: () => "m-fixed" });

    onDelta("a");
    log.append({ type: "assistant", message: { role: "assistant", content: "a" } });

    expect(events).toEqual([{ type: "text_delta", messageId: "m-fixed", text: "a" }]);
  });

  it("keeps an event in the log when the sink throws", () => {
    const inner = new InMemoryEventLog();
    const { log } = tapLog(inner, () => {
      throw new Error("host went away");
    });

    expect(() => log.append({ type: "tool_intent", call, effectId: "e1" })).toThrow("host went away");
    expect(inner.events).toHaveLength(1);
  });
});

describe("host stream over a real loop run", () => {
  const config = { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 };

  it("covers a non-streaming adapter: tool events plus one delta per message", async () => {
    const registry = new MapToolRegistry();
    registry.register({
      name: "noop",
      description: "does nothing",
      inputSchema: { type: "object" },
      dangerLevel: 0,
      execute: async () => ({ ok: true, output: "ok", truncated: false }),
    });
    const model = new MockAdapter([
      { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ]);

    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log, onDelta } = tapLog(inner, sink);

    const term = await runAgentLoop("do", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config,
      log,
      onDelta,
    });

    expect(term.reason).toBe("completed");
    expect(events.map((e) => e.type)).toEqual(["text_delta", "tool_start", "tool_end", "text_delta", "stopped"]);
    const deltas = events.filter((e) => e.type === "text_delta");
    expect(deltas.map((e) => (e.type === "text_delta" ? e.text : ""))).toEqual(["trying", "Done."]);
    expect(new Set(deltas.map((e) => (e.type === "text_delta" ? e.messageId : ""))).size).toBe(2);
  });

  it("covers a streaming adapter: deltas arrive before the message closes", async () => {
    const model: ModelAdapter = {
      async generate(): Promise<Message> {
        throw new Error("generate must not be used when onDelta is set");
      },
      async generateStream(_m: Message[], _t: Tool[], onDelta: (text: string) => void): Promise<Message> {
        onDelta("Hel");
        onDelta("lo");
        return { role: "assistant", content: "Hello" };
      },
    };
    const registry = new MapToolRegistry();
    const inner = new InMemoryEventLog();
    const { events, sink } = collect();
    const { log, onDelta } = tapLog(inner, sink);

    const term = await runAgentLoop("do", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config,
      log,
      onDelta,
    });

    expect(term.reason).toBe("completed");
    expect(events).toEqual([
      { type: "text_delta", messageId: "msg_1", text: "Hel" },
      { type: "text_delta", messageId: "msg_1", text: "lo" },
      { type: "stopped", term },
    ]);
  });
});
