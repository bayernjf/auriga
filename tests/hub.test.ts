import { describe, it, expect } from "vitest";
import { ModelHubAdapter } from "../src/model/hub.js";
import type { Message, Tool } from "../src/types.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function catalog(...models: unknown[]): Response {
  return jsonResponse({ project: "t", revision: 1, fetched_at: "x", models });
}

const primary = {
  model: "ark-code-latest",
  alias: "content",
  role: "primary",
  protocol: "openai-compatible",
  base_url: "https://ark.example.com/api/v3",
  api_key: "upstream-key",
  endpoints: { chat: "/chat/completions" },
};

const messages: Message[] = [{ role: "user", content: "hi" }];
const tools: Tool[] = [];

describe("ModelHubAdapter", () => {
  it("resolves role=primary and delegates to the upstream chat endpoint", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (calls.length === 1) {
        return catalog({ ...primary, role: "secondary", model: "other" }, primary);
      }
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "hello" } }] });
    }) as typeof fetch;

    const adapter = new ModelHubAdapter({ hubUrl: "http://hub", hubToken: "tok" }, fetchImpl);
    const msg = await adapter.generate(messages, tools);

    expect(msg.content).toBe("hello");
    expect(calls[0]?.url).toBe("http://hub/pub/v1/models");
    expect(calls[1]?.url).toBe("https://ark.example.com/api/v3/chat/completions");
    const auth = (calls[1]?.init.headers as Record<string, string> | undefined)?.Authorization;
    expect(auth).toBe("Bearer upstream-key");
  });

  it("selects a model by alias", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      if (n === 1) return catalog(primary);
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] });
    }) as typeof fetch;

    const adapter = new ModelHubAdapter({ hubUrl: "http://hub", hubToken: "tok", model: "content" }, fetchImpl);
    const msg = await adapter.generate(messages, tools);
    expect(msg.content).toBe("ok");
  });

  it("throws when the catalog has no models", async () => {
    const fetchImpl = (async () => catalog()) as typeof fetch;
    const adapter = new ModelHubAdapter({ hubUrl: "http://hub", hubToken: "tok" }, fetchImpl);
    await expect(adapter.generate(messages, tools)).rejects.toThrow("no models");
  });

  it("throws on unsupported protocol", async () => {
    const fetchImpl = (async () => catalog({ ...primary, protocol: "anthropic" })) as typeof fetch;
    const adapter = new ModelHubAdapter({ hubUrl: "http://hub", hubToken: "tok" }, fetchImpl);
    await expect(adapter.generate(messages, tools)).rejects.toThrow("unsupported");
  });

  it("streams through the hub path and calls onDelta", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      calls.push(String(url));
      if (calls.length === 1) return catalog(primary);
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          for (const chunk of [
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: { content: "lo" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
            "data: [DONE]\n\n",
          ]) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;

    const adapter = new ModelHubAdapter({ hubUrl: "http://hub", hubToken: "tok" }, fetchImpl);
    const deltas: string[] = [];
    const msg = await adapter.generateStream!(messages, tools, (t) => deltas.push(t));

    expect(deltas).toEqual(["Hel", "lo"]);
    expect(msg.content).toBe("Hello");
    expect(msg.finishReason).toBe("stop");
    // The catalog is pulled once; the stream goes to the upstream endpoint.
    expect(calls).toEqual(["http://hub/pub/v1/models", "https://ark.example.com/api/v3/chat/completions"]);
  });

  it("reuses one inner adapter across generate and generateStream", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      if (n === 1) return catalog(primary);
      if (n === 2) return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "one" } }] });
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "two" }, finish_reason: "stop" }] })}\n\n`));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;

    const adapter = new ModelHubAdapter({ hubUrl: "http://hub", hubToken: "tok" }, fetchImpl);
    await adapter.generate(messages, tools);
    const msg = await adapter.generateStream!(messages, tools, () => {});
    expect(msg.content).toBe("two");
    expect(n).toBe(3);
  });
});
