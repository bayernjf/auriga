import { describe, expect, it } from "vitest";
import { OpenAIAdapter } from "../src/model/openai.js";
import { ModelKitAdapter } from "../src/model/kit.js";
import { FallbackModelAdapter } from "../src/model/fallback.js";
import { ModelTimeoutError, classifyModelFailure } from "../src/model/resilience.js";
import { freshCachePath } from "./helpers/kit.js";
import type { Message, Tool } from "../src/types.js";

const messages: Message[] = [{ role: "user", content: "hi" }];
const tools: Tool[] = [];
const config = { baseUrl: "https://x", apiKey: "k", model: "m" };

type Signal = AbortSignal | null | undefined;

/** Test doubles accept any url; each is cast to `typeof fetch` where it is injected. */
type LooseFetch = (url: unknown, init?: RequestInit) => Promise<Response>;

/** An upstream that answers at once and reports the signal the request carried. */
function answeringFetch(onRequest: (signal: Signal) => void): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    onRequest(init?.signal);
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

/** An upstream that never answers and only stops when the request signal aborts. */
function hangingFetch(): LooseFetch {
  return (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal) signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

/** An upstream that sends headers for a stream but never emits any output. */
function silentStreamFetch(): typeof fetch {
  return ((_url: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    });
    return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
  }) as typeof fetch;
}

/** An upstream that sends one chunk and then keeps the stream open forever. */
function stallingStreamFetch(): typeof fetch {
  return ((_url: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = { choices: [{ delta: { content: "partial" }, finish_reason: null }] };
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
        signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      },
    });
    return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
  }) as typeof fetch;
}

async function failure(pending: Promise<unknown>): Promise<Error> {
  try {
    await pending;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the request to fail");
}

describe("OpenAIAdapter request deadline", () => {
  it("names the deadline when the upstream never answers", async () => {
    const adapter = new OpenAIAdapter({ ...config, requestTimeoutMs: 20 }, hangingFetch() as typeof fetch);
    const error = await failure(adapter.generate(messages, tools));
    expect(error.message).toBe("model request timed out after 20ms");
    expect((error.cause as { name?: string }).name).toBe("TimeoutError");
  });

  it("keeps the deadline while streaming the body", async () => {
    const adapter = new OpenAIAdapter({ ...config, requestTimeoutMs: 20 }, stallingStreamFetch());
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error.message).toMatch(/timed out after 20ms/);
    expect(deltas).toEqual(["partial"]);
  });

  it("passes a caller abort through untouched", async () => {
    const controller = new AbortController();
    const adapter = new OpenAIAdapter({ ...config, requestTimeoutMs: 60_000 }, hangingFetch() as typeof fetch);
    const pending = adapter.generate(messages, tools, controller.signal);
    setTimeout(() => controller.abort(), 10);
    const error = await failure(pending);
    expect(error.name).toBe("AbortError");
    expect(error.message).not.toMatch(/timed out/);
  });

  it("always races the request against a deadline", async () => {
    const seen: Signal[] = [];
    const adapter = new OpenAIAdapter(config, answeringFetch((signal) => seen.push(signal)));
    expect((await adapter.generate(messages, tools)).content).toBe("ok");
    expect(seen[0]).toBeInstanceOf(AbortSignal);
  });

  it("aborts a stalled stream at the first-response deadline before the overall deadline", async () => {
    const adapter = new OpenAIAdapter(
      { ...config, requestTimeoutMs: 600_000, firstResponseTimeoutMs: 15 },
      silentStreamFetch(),
    );
    const error = await failure(adapter.generateStream(messages, tools, () => {}));
    expect(error.message).toBe("model first response timed out after 15ms");
    expect(error).toBeInstanceOf(ModelTimeoutError);
    expect((error as ModelTimeoutError).phase).toBe("first_response");
    expect(classifyModelFailure(error)).toMatchObject({ kind: "timeout", retryable: true, fallbackEligible: true });
  });

  it("keeps the overall deadline after the first output has arrived", async () => {
    const adapter = new OpenAIAdapter(
      { ...config, requestTimeoutMs: 80, firstResponseTimeoutMs: 15 },
      stallingStreamFetch(),
    );
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error.message).toBe("model request timed out after 80ms");
    expect((error as ModelTimeoutError).phase).toBe("request");
    expect(deltas).toEqual(["partial"]);
  });

  it("applies the first-response deadline to non-streaming requests too", async () => {
    const adapter = new OpenAIAdapter(
      { ...config, requestTimeoutMs: 600_000, firstResponseTimeoutMs: 15 },
      hangingFetch() as typeof fetch,
    );
    const error = await failure(adapter.generate(messages, tools));
    expect(error.message).toBe("model first response timed out after 15ms");
    expect((error as ModelTimeoutError).phase).toBe("first_response");
  });

  it("lets a fallback take over after the primary first-response timeout", async () => {
    const primary = new OpenAIAdapter(
      { ...config, model: "primary", requestTimeoutMs: 600_000, firstResponseTimeoutMs: 15 },
      silentStreamFetch(),
    );
    const backup = new OpenAIAdapter({ ...config, model: "backup" }, answeringFetch(() => {}));
    const adapter = new FallbackModelAdapter({
      targets: [
        { label: "primary", create: () => primary },
        { label: "backup", create: () => backup },
      ],
    });
    const msg = await adapter.generate(messages, tools);
    expect(msg.content).toBe("ok");
    expect(adapter.lastModel).toBe("backup");
    const events = adapter.drainAuditEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toContain("model first response timed out after 15ms");
  });

  it("aborts a stalled stream at the idle deadline after partial output", async () => {
    const adapter = new OpenAIAdapter(
      { ...config, requestTimeoutMs: 600_000, streamIdleTimeoutMs: 30 },
      stallingStreamFetch(),
    );
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error.message).toBe("model stream idle timed out after 30ms");
    expect((error as ModelTimeoutError).phase).toBe("stream_idle");
    expect(deltas).toEqual(["partial"]);
  });

  it("can switch the deadline off", async () => {
    const seen: Signal[] = [];
    const adapter = new OpenAIAdapter({ ...config, requestTimeoutMs: 0 }, answeringFetch((signal) => seen.push(signal)));
    await adapter.generate(messages, tools);
    expect(seen[0]).toBeUndefined();
  });
});

describe("ModelKitAdapter request deadline", () => {
  it("carries the configured deadline to the upstream chat request", async () => {
    const model = {
      assignment_id: "asn_1",
      model: "ark-code-latest",
      alias: "code",
      role: "primary",
      modalities: ["text"],
      protocol: "openai-compatible",
      base_url: "https://ark.example.com/api/v3",
      api_key: "upstream-key",
      endpoints: { chat: "/chat/completions" },
    };
    const fetchImpl = ((url: unknown, init?: RequestInit) => {
      if (String(url).endsWith("/pub/v1/models")) {
        const body = JSON.stringify({ models: [model] });
        return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      return hangingFetch()(url, init);
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", requestTimeoutMs: 15, cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    const error = await failure(adapter.generate(messages, tools));
    expect(error.message).toBe("model request timed out after 15ms");
  });

  it("carries the configured first-response deadline to the upstream chat request", async () => {
    const model = {
      assignment_id: "asn_1",
      model: "ark-code-latest",
      alias: "code",
      role: "primary",
      modalities: ["text"],
      protocol: "openai-compatible",
      base_url: "https://ark.example.com/api/v3",
      api_key: "upstream-key",
      endpoints: { chat: "/chat/completions" },
    };
    const fetchImpl = ((url: unknown, init?: RequestInit) => {
      if (String(url).endsWith("/pub/v1/models")) {
        const body = JSON.stringify({ models: [model] });
        return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      return hangingFetch()(url, init);
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      {
        hubUrl: "http://hub",
        hubToken: "tok",
        requestTimeoutMs: 600_000,
        firstResponseTimeoutMs: 15,
        cachePath: freshCachePath(),
        fetchImpl,
      },
      fetchImpl,
    );
    const error = await failure(adapter.generate(messages, tools));
    expect(error.message).toBe("model first response timed out after 15ms");
  });

  it("carries the configured stream idle deadline to the upstream chat request", async () => {
    const model = {
      assignment_id: "asn_1",
      model: "ark-code-latest",
      alias: "code",
      role: "primary",
      modalities: ["text"],
      protocol: "openai-compatible",
      base_url: "https://ark.example.com/api/v3",
      api_key: "upstream-key",
      endpoints: { chat: "/chat/completions" },
    };
    const fetchImpl = ((url: unknown, init?: RequestInit) => {
      if (String(url).endsWith("/pub/v1/models")) {
        const body = JSON.stringify({ models: [model] });
        return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      return (stallingStreamFetch() as unknown as LooseFetch)(url, init);
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      {
        hubUrl: "http://hub",
        hubToken: "tok",
        requestTimeoutMs: 600_000,
        streamIdleTimeoutMs: 30,
        cachePath: freshCachePath(),
        fetchImpl,
      },
      fetchImpl,
    );
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error.message).toBe("model stream idle timed out after 30ms");
    expect(deltas).toEqual(["partial"]);
  });
});
