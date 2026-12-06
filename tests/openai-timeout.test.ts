import { describe, expect, it } from "vitest";
import { OpenAIAdapter } from "../src/model/openai.js";
import { ModelKitAdapter } from "../src/model/kit.js";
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
});
