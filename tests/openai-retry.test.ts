import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIAdapter } from "../src/model/openai.js";
import type { Message, Tool } from "../src/types.js";

const messages: Message[] = [{ role: "user", content: "hi" }];
const tools: Tool[] = [];
const config = { baseUrl: "https://x", apiKey: "k", model: "m", requestTimeoutMs: 0 };

function okBody(): string {
  return JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("OpenAIAdapter rate-limit retry", () => {
  it("retries a 429 with backoff and then succeeds", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
      return new Response(okBody(), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    await vi.advanceTimersByTimeAsync(1_500);
    const msg = await pending;

    expect(calls).toBe(2);
    expect(msg.content).toBe("ok");
  });

  it("gives up after the retry budget and surfaces the 429", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("slow down", { status: 429, headers: { "retry-after": "1" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    const caught = pending.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(90_000);
    const err = (await caught) as Error;

    expect(calls).toBe(6);
    expect(String(err)).toContain("429");
  });

  it("waits through a 60s backoff window and succeeds on the sixth attempt without Retry-After", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls <= 5) return new Response("slow down", { status: 429 });
      return new Response(okBody(), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    const caught = pending.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(calls).toBe(5);
    await vi.advanceTimersByTimeAsync(2);
    const result = await caught;
    expect(result).not.toBeInstanceOf(Error);
    expect(calls).toBe(6);
    expect((result as { content?: string }).content).toBe("ok");
  });

  it("does not retry a deterministic 400", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("bad request", { status: 400 });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    const caught = pending.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(60_000);
    const err = (await caught) as Error;

    expect(calls).toBe(1);
    expect(String(err)).toContain("400");
  });

  it("retries a transient 503 with a bounded budget and surfaces the real status", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("upstream exploded", { status: 503 });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    const caught = pending.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(60_000);
    const err = (await caught) as Error;

    expect(calls).toBe(3);
    expect(String(err)).toContain("503");
  });

  it("recovers from a 503 and a 408 when the next attempt succeeds", async () => {
    vi.useFakeTimers();
    const statuses = [503, 408];
    const fetchImpl = (async () => {
      const status = statuses.shift();
      if (status !== undefined) return new Response("transient", { status });
      return new Response(okBody(), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    await vi.advanceTimersByTimeAsync(2_000);
    const msg = await pending;
    expect(msg.content).toBe("ok");
  });

  it("retries a connection failure and succeeds on the next attempt", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
        });
      }
      return new Response(okBody(), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);

    const pending = adapter.generate(messages, tools);
    await vi.advanceTimersByTimeAsync(500);
    const msg = await pending;
    expect(msg.content).toBe("ok");
    expect(calls).toBe(2);
  });

  it("does not retry deterministic 401/403 or protocol errors", async () => {
    vi.useFakeTimers();
    for (const status of [401, 403, 404]) {
      let calls = 0;
      const fetchImpl = (async () => {
        calls += 1;
        return new Response("denied", { status });
      }) as typeof fetch;
      const adapter = new OpenAIAdapter(config, fetchImpl);
      const pending = adapter.generate(messages, tools);
      const caught = pending.catch((e) => e as Error);
      await vi.advanceTimersByTimeAsync(60_000);
      const err = (await caught) as Error;
      expect(calls, String(status)).toBe(1);
      expect(String(err)).toContain(String(status));
    }
  });

  it("retries a per-attempt timeout when no output was produced", async () => {
    let calls = 0;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
      }
      return new Response(okBody(), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter({ ...config, requestTimeoutMs: 20 }, fetchImpl);
    const msg = await adapter.generate(messages, tools);
    expect(msg.content).toBe("ok");
    expect(calls).toBe(2);
  });
});
