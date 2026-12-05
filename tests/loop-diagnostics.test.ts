import { describe, expect, it } from "vitest";
import { runAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import type { LogEvent } from "../src/log/events.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { LoopDeps } from "../src/loop/loop.js";
import type { Message, Tool } from "../src/types.js";

type ModelCall = Extract<LogEvent, { type: "model_call" }>;

const wideOutputTool: Tool = {
  name: "noop",
  description: "no-op",
  inputSchema: { type: "object", properties: {} },
  async execute() {
    return { ok: true, output: "x".repeat(500), truncated: false };
  },
};

function makeDeps(model: ModelAdapter, log: InMemoryEventLog): LoopDeps {
  const registry = new MapToolRegistry();
  registry.register(wideOutputTool);
  return {
    assembler: new FullReplayAssembler(),
    model,
    registry,
    executor: new DefaultToolExecutor(registry, 8000),
    config: { cwd: "/tmp", maxTurns: 10, maxOutputTokens: 8000 },
    log,
  };
}

function modelCalls(log: InMemoryEventLog): ModelCall[] {
  return log.events.filter((e): e is ModelCall => e.type === "model_call");
}

const hasToolMessage = (messages: Message[]): boolean => messages.some((m) => m.role === "tool");

describe("model_call diagnostics", () => {
  it("records one event per request with its duration and payload size", async () => {
    const log = new InMemoryEventLog();
    const model: ModelAdapter = {
      async generate(messages) {
        if (!hasToolMessage(messages)) await new Promise((resolve) => setTimeout(resolve, 15));
        if (hasToolMessage(messages)) return { role: "assistant", content: "Done." };
        return { role: "assistant", content: "", toolCalls: [{ id: "c", name: "noop", arguments: {} }] };
      },
    };

    const t = await runAgentLoop("do x", makeDeps(model, log));

    expect(t.reason).toBe("completed");
    const calls = modelCalls(log);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.ok)).toBe(true);
    expect(calls[0]?.elapsedMs).toBeGreaterThanOrEqual(10);
    // The second request carries the tool result, so it is the larger payload.
    expect(calls[1]?.requestBytes).toBeGreaterThan(calls[0]?.requestBytes ?? 0);

    // The diagnostic sits ahead of the message it produced, and never reaches the model.
    expect(log.events.map((e) => e.type)).toEqual([
      "goal",
      "model_call",
      "assistant",
      "tool_intent",
      "tool_settled",
      "model_call",
      "assistant",
      "termination",
    ]);
    expect(log.replayMessages()).toHaveLength(4);
  });

  it("records the failed request ahead of the termination, with size and duration", async () => {
    const log = new InMemoryEventLog();
    const model: ModelAdapter = {
      async generate() {
        await new Promise((resolve) => setTimeout(resolve, 12));
        const cause = Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" });
        throw Object.assign(new TypeError("fetch failed"), { cause });
      },
    };

    const t = await runAgentLoop("do x", makeDeps(model, log));

    expect(t.reason).toBe("error");
    const calls = modelCalls(log);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.ok).toBe(false);
    expect(calls[0]?.error).toContain("UND_ERR_HEADERS_TIMEOUT");
    expect(calls[0]?.elapsedMs).toBeGreaterThanOrEqual(10);
    expect(t.lastOutput).toMatch(
      /^fetch failed ← caused by: Headers Timeout Error \[UND_ERR_HEADERS_TIMEOUT\] \(\d+ms into a ~[\d.]+ [KM]?B request, 2 messages\)$/,
    );
    expect(log.events.map((e) => e.type)).toEqual(["goal", "model_call", "termination"]);
  });

  it("dates every event, in order, so a failure can be placed on a timeline", async () => {
    const log = new InMemoryEventLog();
    const model = new (await import("../src/model/mock.js")).MockAdapter([
      { role: "assistant", content: "", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ]);

    await runAgentLoop("do x", makeDeps(model, log));

    const times = log.events.map((e) => e.at);
    expect(times.every((at) => typeof at === "number")).toBe(true);
    expect(times).toEqual([...times].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });
});
