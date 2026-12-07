import { describe, expect, it } from "vitest";
import { OpenAIAdapter } from "../src/model/openai.js";
import { ModelKitAdapter } from "../src/model/kit.js";
import { freshCachePath } from "./helpers/kit.js";
import { addUsage, emptyUsage, parseUsage } from "../src/model/usage.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import type { Message, TokenUsage, Tool } from "../src/types.js";
import type { ModelAdapter } from "../src/model/adapter.js";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

const noTools: Tool[] = [];

describe("parseUsage", () => {
  it("reads the OpenAI snake_case shape", () => {
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    });
  });

  it("accepts camelCase and input/output aliases", () => {
    expect(parseUsage({ promptTokens: 3, completionTokens: 2 })).toEqual({
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
    });
    expect(parseUsage({ input_tokens: 7, output_tokens: 1, total_tokens: 8 })).toEqual({
      promptTokens: 7,
      completionTokens: 1,
      totalTokens: 8,
    });
  });

  it("returns undefined when nothing was reported", () => {
    expect(parseUsage(undefined)).toBeUndefined();
    expect(parseUsage({})).toBeUndefined();
    expect(parseUsage("nope")).toBeUndefined();
  });

  it("adds and zeroes usage", () => {
    const a: TokenUsage = { promptTokens: 1, completionTokens: 2, totalTokens: 3 };
    expect(addUsage(a, a)).toEqual({ promptTokens: 2, completionTokens: 4, totalTokens: 6 });
    expect(addUsage(emptyUsage(), a)).toEqual(a);
  });
});

describe("OpenAIAdapter usage", () => {
  it("exposes usage from a non-streaming response", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })) as unknown as typeof fetch;
    const adapter = new OpenAIAdapter({ baseUrl: "http://x", apiKey: "k", model: "m" }, fetchImpl);
    expect(adapter.lastUsage).toBeUndefined();
    await adapter.generate([{ role: "user", content: "go" }], noTools);
    expect(adapter.lastUsage).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
  });

  it("leaves usage undefined when the provider omits it", async () => {
    const fetchImpl = (async () => jsonResponse({ choices: [{ message: { content: "hi" } }] })) as unknown as typeof fetch;
    const adapter = new OpenAIAdapter({ baseUrl: "http://x", apiKey: "k", model: "m" }, fetchImpl);
    await adapter.generate([{ role: "user", content: "go" }], noTools);
    expect(adapter.lastUsage).toBeUndefined();
  });

  it("asks for usage on a stream by default, and can be told not to", async () => {
    const bodies: string[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("data: [DONE]\n\n", { status: 200 });
    }) as unknown as typeof fetch;

    const on = new OpenAIAdapter({ baseUrl: "http://x", apiKey: "k", model: "m" }, fetchImpl);
    await on.generateStream([{ role: "user", content: "go" }], noTools, () => {});
    expect(bodies[0]).toContain("stream_options");

    const off = new OpenAIAdapter({ baseUrl: "http://x", apiKey: "k", model: "m", includeStreamUsage: false }, fetchImpl);
    await off.generateStream([{ role: "user", content: "go" }], noTools, () => {});
    expect(bodies[1]).not.toContain("stream_options");
  });

  it("retries without stream_options when a gateway rejects the field", async () => {
    const bodies: string[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      if (body.includes("stream_options")) {
        return new Response('{"error":"unknown field stream_options"}', { status: 400 });
      }
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }) as unknown as typeof fetch;

    const adapter = new OpenAIAdapter({ baseUrl: "http://x", apiKey: "k", model: "m" }, fetchImpl);
    const seen: string[] = [];
    const reply = await adapter.generateStream([{ role: "user", content: "go" }], noTools, (t) => seen.push(t));
    expect(reply.content).toBe("hi");
    expect(seen.join("")).toBe("hi");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toContain("stream_options");

    // The rejection is remembered: the next call does not ask again.
    await adapter.generateStream([{ role: "user", content: "go" }], noTools, () => {});
    expect(bodies.at(-1)).not.toContain("stream_options");
    expect(bodies).toHaveLength(3);
  });

  it("reads usage from a streaming chunk", async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":1,"total_tokens":5}}\n\n' +
      "data: [DONE]\n\n";
    const fetchImpl = (async () => new Response(sse, { status: 200 })) as unknown as typeof fetch;
    const adapter = new OpenAIAdapter(
      { baseUrl: "http://x", apiKey: "k", model: "m", includeStreamUsage: true },
      fetchImpl,
    );
    await adapter.generateStream([{ role: "user", content: "go" }], noTools, () => {});
    expect(adapter.lastUsage).toEqual({ promptTokens: 4, completionTokens: 1, totalTokens: 5 });
  });
});

describe("ModelKitAdapter usage", () => {
  it("keeps one inner adapter so usage survives across calls", async () => {
    let catalogCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.includes("/pub/v1/models")) {
        catalogCalls += 1;
        return jsonResponse({
          project: "auriga",
          revision: 1,
          models: [
            {
              assignment_id: "asn_1",
              model: "m",
              alias: null,
              role: "primary",
              modalities: ["text"],
              protocol: "openai-compatible",
              base_url: "http://up",
              api_key: "k",
              endpoints: { chat: "/chat/completions" },
            },
          ],
        });
      }
      if (url.includes("/pub/v1/usage")) return jsonResponse({ ok: true });
      return jsonResponse({
        choices: [{ message: { content: "hi" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      });
    }) as unknown as typeof fetch;

    const hub = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "t", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await hub.generate([{ role: "user", content: "a" }], noTools);
    expect(hub.lastUsage).toEqual({ promptTokens: 2, completionTokens: 1, totalTokens: 3 });
    await hub.generate([{ role: "user", content: "b" }], noTools);
    expect(catalogCalls).toBe(1);
    expect(hub.lastUsage).toEqual({ promptTokens: 2, completionTokens: 1, totalTokens: 3 });
  });
});

function usageModel(perCall: TokenUsage): ModelAdapter {
  let calls = 0;
  return {
    get lastUsage(): TokenUsage | undefined {
      return calls > 0 ? perCall : undefined;
    },
    async generate(): Promise<Message> {
      calls += 1;
      return { role: "assistant", content: `turn ${calls}` };
    },
  };
}

describe("loop usage accounting", () => {
  it("records a usage event per call and totals them on termination", async () => {
    const registry = new MapToolRegistry();
    const log = new InMemoryEventLog();
    const model = usageModel({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });

    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 8000 },
      log,
    });

    expect(log.events.filter((e) => e.type === "usage")).toHaveLength(1);
    expect(term.usage).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });
  });

  it("leaves termination usage absent when the adapter reports none", async () => {
    const registry = new MapToolRegistry();
    const log = new InMemoryEventLog();
    const model: ModelAdapter = {
      async generate(): Promise<Message> {
        return { role: "assistant", content: "done" };
      },
    };

    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 8000 },
      log,
    });

    expect(term.usage).toBeUndefined();
    expect(log.events.some((e) => e.type === "usage")).toBe(false);
  });

  it("does not replay usage events as messages", () => {
    const log = new InMemoryEventLog();
    log.append({ type: "goal", message: { role: "user", content: "go" } });
    log.append({ type: "usage", usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } });
    log.append({ type: "assistant", message: { role: "assistant", content: "done" } });
    expect(log.replayMessages()).toEqual([
      { role: "user", content: "go" },
      { role: "assistant", content: "done" },
    ]);
  });
});

describe("parseUsage · cache and reasoning details", () => {
  it("reads prompt_tokens_details.cached_tokens and completion_tokens_details.reasoning_tokens", () => {
    expect(
      parseUsage({
        prompt_tokens: 100,
        completion_tokens: 40,
        total_tokens: 140,
        prompt_tokens_details: { cached_tokens: 64 },
        completion_tokens_details: { reasoning_tokens: 12 },
      }),
    ).toEqual({
      promptTokens: 100,
      completionTokens: 40,
      totalTokens: 140,
      cacheReadTokens: 64,
      reasoningTokens: 12,
    });
  });

  it("keeps the fields absent when the provider does not report them", () => {
    const usage = parseUsage({ prompt_tokens: 1, completion_tokens: 1 });
    expect(usage).toEqual({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
    expect(usage).not.toHaveProperty("cacheReadTokens");
    expect(usage).not.toHaveProperty("reasoningTokens");
  });

  it("accumulates details in addUsage and stays undefined when neither side has them", () => {
    expect(
      addUsage(
        { promptTokens: 10, completionTokens: 1, totalTokens: 11, cacheReadTokens: 4, reasoningTokens: 2 },
        { promptTokens: 5, completionTokens: 1, totalTokens: 6, cacheReadTokens: 3, reasoningTokens: 1 },
      ),
    ).toEqual({
      promptTokens: 15,
      completionTokens: 2,
      totalTokens: 17,
      cacheReadTokens: 7,
      reasoningTokens: 3,
    });

    const plain = addUsage(emptyUsage(), { promptTokens: 1, completionTokens: 1, totalTokens: 2 });
    expect(plain).not.toHaveProperty("cacheReadTokens");
    expect(plain).not.toHaveProperty("reasoningTokens");
  });
});
