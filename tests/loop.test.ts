import { describe, it, expect } from "vitest";
import { runAgentLoop } from "../src/loop/loop.js";
import type { LoopDeps } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MockAdapter } from "../src/model/mock.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message, Tool } from "../src/types.js";

const noopTool: Tool = {
  name: "noop",
  description: "no-op",
  inputSchema: { type: "object", properties: {} },
  async execute() {
    return { ok: true, output: "ok", truncated: false };
  },
};

function makeDeps(model: ModelAdapter, opts?: { maxTurns?: number; loopThreshold?: number }): LoopDeps {
  const registry = new MapToolRegistry();
  registry.register(noopTool);
  const deps: LoopDeps = {
    assembler: new FullReplayAssembler(),
    model,
    registry,
    executor: new DefaultToolExecutor(registry, 8000),
    config: { cwd: "/tmp", maxTurns: opts?.maxTurns ?? 50, maxOutputTokens: 8000 },
  };
  if (opts?.loopThreshold !== undefined) deps.loopThreshold = opts.loopThreshold;
  return deps;
}

const alwaysTool: ModelAdapter = {
  async generate() {
    return { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] };
  },
};

describe("runAgentLoop", () => {
  it("stops with completed when the model returns no tool call", async () => {
    const model = new MockAdapter([{ role: "assistant", content: "Done." }]);
    const t = await runAgentLoop("do x", makeDeps(model));
    expect(t.reason).toBe("completed");
    expect(t.turns).toBe(1);
    expect(t.lastOutput).toBe("Done.");
  });

  it("stops with max_turns when the turn budget is exhausted", async () => {
    const t = await runAgentLoop("do x", makeDeps(alwaysTool, { maxTurns: 2, loopThreshold: 3 }));
    expect(t.reason).toBe("max_turns");
    expect(t.turns).toBe(2);
  });

  it("stops with loop_detected on repeated identical assistant output", async () => {
    const t = await runAgentLoop("do x", makeDeps(alwaysTool, { maxTurns: 50, loopThreshold: 3 }));
    expect(t.reason).toBe("loop_detected");
    expect(t.turns).toBe(3);
  });

  it("aborts a running turn with reason aborted", async () => {
    const controller = new AbortController();
    const waiting: ModelAdapter = {
      generate: () =>
        new Promise<Message>((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    };
    const deps = makeDeps(waiting);
    deps.signal = controller.signal;
    const running = runAgentLoop("wait", deps);
    setTimeout(() => controller.abort(), 10);
    const t = await running;
    expect(t.reason).toBe("aborted");
    expect(t.lastOutput).toBe("aborted by user");
  });

  it("returns error for an unregistered tool", async () => {
    const model = new MockAdapter([
      { role: "assistant", content: "try", toolCalls: [{ id: "c", name: "missing", arguments: {} }] },
    ]);
    const t = await runAgentLoop("do x", makeDeps(model));
    expect(t.reason).toBe("error");
    expect(t.lastOutput).toContain("not allowed");
  });

  it("fails tool calls without executing when the output was truncated", async () => {
    let executed = 0;
    const countingTool: Tool = {
      name: "noop",
      description: "no-op",
      inputSchema: { type: "object", properties: {} },
      async execute() {
        executed += 1;
        return { ok: true, output: "ok", truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(countingTool);
    const responses: Message[] = [
      { role: "assistant", content: "", finishReason: "length", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ];
    const deps: LoopDeps = {
      assembler: new FullReplayAssembler(),
      model: new MockAdapter(responses),
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 },
    };
    const t = await runAgentLoop("do x", deps);
    expect(executed).toBe(0);
    expect(t.reason).toBe("completed");
    expect(t.turns).toBe(2);
  });

  it("drains steering messages before completing", async () => {
    const model = new MockAdapter([
      { role: "assistant", content: "first done." },
      { role: "assistant", content: "second done." },
    ]);
    const steeringQueue: Message[] = [{ role: "user", content: "also do Y" }];
    const deps = makeDeps(model);
    deps.getSteeringMessages = async () => steeringQueue.splice(0);
    const t = await runAgentLoop("do X", deps);
    expect(t.reason).toBe("completed");
    expect(t.turns).toBe(2);
    expect(t.lastOutput).toBe("second done.");
  });

  it("records paired tool intent/settled events with the same effectId", async () => {
    const log = new InMemoryEventLog();
    const model = new MockAdapter([
      { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ]);
    const deps = makeDeps(model);
    deps.log = log;
    const t = await runAgentLoop("do x", deps);
    expect(t.reason).toBe("completed");

    const intents = log.events.filter((e) => e.type === "tool_intent");
    const settled = log.events.filter((e) => e.type === "tool_settled");
    expect(intents).toHaveLength(1);
    expect(settled).toHaveLength(1);

    const intent = intents[0];
    const settle = settled[0];
    if (intent?.type === "tool_intent" && settle?.type === "tool_settled") {
      expect(intent.effectId).toBe(settle.effectId);
      expect(settle.result.effectId).toBe(settle.effectId);
    }
    expect(log.pendingEffects()).toEqual([]);
  });

  it("replies to every tool call when a turn returns several", async () => {
    let executed = 0;
    const countingTool: Tool = { ...noopTool, async execute() {
      executed += 1;
      return { ok: true, output: "ok", truncated: false };
    } };
    const registry = new MapToolRegistry();
    registry.register(countingTool);
    const log = new InMemoryEventLog();
    const requests: Message[][] = [];
    const model: ModelAdapter = {
      async generate(messages) {
        requests.push(messages);
        if (requests.length === 1) {
          return {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "a", name: "noop", arguments: {} },
              { id: "b", name: "noop", arguments: {} },
              { id: "c", name: "noop", arguments: {} },
            ],
          };
        }
        return { role: "assistant", content: "Done." };
      },
    };
    // Registry and executor must share the counting tool, or the run bypasses the counter.
    const t = await runAgentLoop("do x", {
      ...makeDeps(model),
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      log,
    });

    expect(t.reason).toBe("completed");
    // Only the first call ran (ADR-0002), but each call id got a tool message.
    expect(executed).toBe(1);
    const replies = (requests[1] ?? []).filter((m) => m.role === "tool").map((m) => m.toolCallId);
    expect(replies).toEqual(["a", "b", "c"]);
    const dropped = [...log.events].filter((e) => e.type === "tool_error").map((e) => (e.type === "tool_error" ? e.call.id : ""));
    expect(dropped).toEqual(["b", "c"]);
    const notice = log.events.find((e) => e.type === "tool_error" && e.call.id === "b");
    expect(notice?.type === "tool_error" ? notice.error : "").toContain("Re-issue it");
    expect(log.pendingEffects()).toEqual([]);
  });
});

describe("assembler usage accounting", () => {
  it("logs usage spent while assembling context", async () => {
    const usage = { promptTokens: 50, completionTokens: 10, totalTokens: 60 };
    const base = new FullReplayAssembler();
    let taken = false;
    const assembler = {
      build: (session: Parameters<typeof base.build>[0], tools: Parameters<typeof base.build>[1]) => base.build(session, tools),
      takeUsage: () => {
        if (taken) return undefined;
        taken = true;
        return usage;
      },
    };
    const log = new InMemoryEventLog();
    const model = new MockAdapter([{ role: "assistant", content: "Done." }]);
    const t = await runAgentLoop("do x", { ...makeDeps(model), assembler, log });
    expect(t.reason).toBe("completed");
    expect(t.usage).toEqual(usage);
    expect(log.events.filter((e) => e.type === "usage")).toHaveLength(1);
  });
});

describe("zero-tool-call output-length truncation guard (AU-157)", () => {
  function recordingDeps(responses: Message[], maxTurns = 50) {
    const seen: Message[][] = [];
    let i = 0;
    const model: ModelAdapter = {
      async generate(messages: Message[]) {
        seen.push([...messages]);
        const m = responses[Math.min(i, responses.length - 1)]!;
        i += 1;
        return m;
      },
      async generateStream(_m: Message[], _t: Tool[], onDelta: (t: string) => void) {
        const m = responses[Math.min(i, responses.length - 1)]!;
        i += 1;
        onDelta(m.content);
        return m;
      },
    };
    const log = new InMemoryEventLog();
    const deps = makeDeps(model, { maxTurns });
    deps.log = log;
    return { deps, log, seen };
  }

  it("nudges instead of reporting completed when a text-only reply is cut off by token limit, then completes", async () => {
    const { deps, log, seen } = recordingDeps([
      { role: "assistant", content: "Now I have a full picture. Let me plan the design: 1. ...".repeat(50), finishReason: "length" },
      { role: "assistant", content: "Done.", finishReason: "stop" },
    ]);
    const t = await runAgentLoop("implement feature", deps);
    expect(t.reason).toBe("completed");
    expect(t.turns).toBe(2);
    const steerings = log.events.filter((e) => e.type === "steering");
    expect(steerings).toHaveLength(1);
    expect(steerings[0]!.message.content).toContain("output token limit");
    // Second model request actually received the steering nudge in context.
    const secondMsgs = seen[1]!;
    expect(secondMsgs.some((m) => m.role === "user" && m.content.includes("output token limit"))).toBe(true);
  });

  it("bounds continuation nudges at 3 when a model keeps emitting truncated text without tools", async () => {
    const { deps, log } = recordingDeps([
      { role: "assistant", content: "planning forever".repeat(100), finishReason: "length" },
    ], 50);
    const t = await runAgentLoop("implement feature", deps);
    expect(t.turns).toBe(4); // 1 initial + 3 nudged continuations, well below maxTurns=50
    expect(log.events.filter((e) => e.type === "steering")).toHaveLength(3);
  });

  it("does not nudge normal non-truncated stop responses", async () => {
    const { deps, log } = recordingDeps([
      { role: "assistant", content: "The answer is 42.", finishReason: "stop" },
    ], 50);
    const t = await runAgentLoop("what is the answer?", deps);
    expect(t.reason).toBe("completed");
    expect(t.turns).toBe(1);
    expect(log.events.filter((e) => e.type === "steering")).toHaveLength(0);
  });

  it("never nudges past maxTurns when truncation happens on the final allowed turn", async () => {
    const { deps, log } = recordingDeps([
      { role: "assistant", content: "cut off", finishReason: "length" },
    ], 2);
    const t = await runAgentLoop("implement feature", deps);
    expect(t.turns).toBe(2);
    expect(log.events.filter((e) => e.type === "steering")).toHaveLength(1);
  });
});
