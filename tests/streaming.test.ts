import { describe, expect, it } from "vitest";
import { OpenAIAdapter } from "../src/model/openai.js";
import { MockAdapter } from "../src/model/mock.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message, Tool } from "../src/types.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { FullReplayAssembler } from "../src/session.js";

function sseData(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

function sseFetch(chunks: string[]): typeof fetch {
  return (async () => {
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
}

const messages: Message[] = [{ role: "user", content: "hi" }];
const tools: Tool[] = [];
const config = { baseUrl: "https://x", apiKey: "k", model: "m" };

describe("OpenAIAdapter.generateStream", () => {
  it("emits content deltas and reassembles the final message", async () => {
    const adapter = new OpenAIAdapter(config, sseFetch([
      sseData({ choices: [{ delta: { content: "Hello" }, finish_reason: null }] }),
      sseData({ choices: [{ delta: { content: " world" }, finish_reason: null }] }),
      sseData({ choices: [{ delta: {}, finish_reason: "stop" }] }),
      "data: [DONE]\n\n",
    ]));
    const deltas: string[] = [];
    const msg = await adapter.generateStream!(messages, tools, (t) => deltas.push(t));
    expect(msg.content).toBe("Hello world");
    expect(msg.finishReason).toBe("stop");
    expect(deltas).toEqual(["Hello", " world"]);
  });

  it("reassembles streamed tool calls from incremental chunks", async () => {
    const adapter = new OpenAIAdapter(config, sseFetch([
      sseData({
        choices: [{
          delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "run_shell", arguments: "" } }] },
          finish_reason: null,
        }],
      }),
      sseData({
        choices: [{
          delta: { tool_calls: [{ index: 0, function: { arguments: '{"command":"pwd"}' } }] },
          finish_reason: null,
        }],
      }),
      sseData({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
      "data: [DONE]\n\n",
    ]));
    const msg = await adapter.generateStream!(messages, tools, () => {});
    expect(msg.toolCalls).toEqual([{ id: "call_1", name: "run_shell", arguments: { command: "pwd" } }]);
    expect(msg.finishReason).toBe("tool_calls");
  });
});

describe("runAgentLoop streaming and tool echo callbacks", () => {
  it("emits tool start/settle around tool execution", async () => {
    const events: string[] = [];
    const registry = new MapToolRegistry();
    registry.register({
      name: "noop",
      description: "",
      inputSchema: {},
      dangerLevel: 0,
      async execute() {
        return { ok: true, output: "ok", truncated: false };
      },
    });
    const model = new MockAdapter([
      { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ]);
    const term = await runAgentLoop("do", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 },
      onToolStart: (c) => events.push(`start:${c.name}`),
      onToolSettle: (c, r) => events.push(`settle:${c.name}:${r.ok}`),
    });
    expect(term.reason).toBe("completed");
    expect(events).toEqual(["start:noop", "settle:noop:true"]);
  });

  it("prefers generateStream and forwards deltas when onDelta is set", async () => {
    const deltas: string[] = [];
    let generated = false;
    const model: ModelAdapter = {
      async generate() {
        generated = true;
        return { role: "assistant", content: "wrong" };
      },
      async generateStream(_m, _t, onDelta) {
        onDelta("streamed");
        return { role: "assistant", content: "streamed" };
      },
    };
    const registry = new MapToolRegistry();
    const term = await runAgentLoop("do", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 },
      onDelta: (t) => deltas.push(t),
    });
    expect(term.reason).toBe("completed");
    expect(term.lastOutput).toBe("streamed");
    expect(deltas).toEqual(["streamed"]);
    expect(generated).toBe(false);
  });
});
