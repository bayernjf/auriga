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
    await vi.advanceTimersByTimeAsync(60_000);
    const err = (await caught) as Error;

    expect(calls).toBe(5);
    expect(String(err)).toContain("429");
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

  it("does not retry a 503: server errors still fail fast with the real status", async () => {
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

    expect(calls).toBe(1);
    expect(String(err)).toContain("503");
  });
});
