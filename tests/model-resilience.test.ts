import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIAdapter, StreamInterruptedError } from "../src/model/openai.js";
import { FallbackModelAdapter } from "../src/model/fallback.js";
import {
  ModelFallbackError,
  ModelRequestError,
  ModelTimeoutError,
  MAX_RETRY_AFTER_MS,
  classifyModelFailure,
  retryAfterMsFromResponse,
  maxAttemptsFor,
} from "../src/model/resilience.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message, TokenUsage, Tool } from "../src/types.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { FullReplayAssembler } from "../src/session.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";

const messages: Message[] = [{ role: "user", content: "hi" }];
const tools: Tool[] = [];
const config = { baseUrl: "https://x", apiKey: "k", model: "m", requestTimeoutMs: 0 };

afterEach(() => {
  vi.useRealTimers();
});

function sse(chunks: unknown[], done = true): string {
  return (
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") +
    (done ? "data: [DONE]\n\n" : "")
  );
}

function sseResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function textChunk(text: string, finish: string | null = null): unknown {
  return { choices: [{ delta: { content: text }, finish_reason: finish }] };
}

async function failure(pending: Promise<unknown>): Promise<Error> {
  try {
    await pending;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected failure");
}

describe("classifyModelFailure (AU-90)", () => {
  it("classifies retryable and deterministic failures", () => {
    expect(classifyModelFailure(new ModelRequestError(429, "slow"))).toMatchObject({
      kind: "rate_limit",
      retryable: true,
      fallbackEligible: true,
    });
    expect(classifyModelFailure(new ModelRequestError(408, "timeout"))).toMatchObject({
      kind: "request_timeout_http",
      retryable: true,
    });
    expect(classifyModelFailure(new ModelRequestError(503, "down"))).toMatchObject({
      kind: "server",
      retryable: true,
      fallbackEligible: true,
    });
    expect(classifyModelFailure(new ModelRequestError(400, "bad"))).toMatchObject({
      kind: "deterministic",
      retryable: false,
      fallbackEligible: false,
    });
    expect(classifyModelFailure(new ModelTimeoutError(20))).toMatchObject({
      kind: "timeout",
      retryable: true,
    });
    const connection = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
    });
    expect(classifyModelFailure(connection)).toMatchObject({ kind: "connection", retryable: true });
  });

  it("treats partial-output stream interruptions as terminal", () => {
    const partial = classifyModelFailure(new StreamInterruptedError("cut", true));
    expect(partial).toMatchObject({ kind: "stream_interrupted", retryable: false, fallbackEligible: false });
    const empty = classifyModelFailure(new StreamInterruptedError("cut", false));
    expect(empty).toMatchObject({ kind: "stream_interrupted", retryable: true, fallbackEligible: true });
  });

  it("classifies daily quota exhausted 429 as non-retryable but fallback-eligible (AU-160)", () => {
    const agnes = new ModelRequestError(
      429,
      JSON.stringify({
        error: {
          message: "今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次，请于 01:03:06 后重试。",
          type: "rate_limit_exceeded",
          code: "rate_limit_exceeded",
        },
      }),
      { retryAfterMs: 298_000 },
    );
    expect(classifyModelFailure(agnes)).toMatchObject({
      kind: "quota_exhausted",
      status: 429,
      retryable: false,
      fallbackEligible: true,
    });
    expect(maxAttemptsFor(agnes)).toBe(1);
    expect(classifyModelFailure(new ModelRequestError(429, "insufficient_quota"))).toMatchObject({
      kind: "quota_exhausted",
      retryable: false,
    });
    expect(classifyModelFailure(new ModelRequestError(429, "rate limited briefly"))).toMatchObject({
      kind: "rate_limit",
      retryable: true,
    });
  });
});

describe("OpenAIAdapter streaming resilience", () => {
  it("retries a transient 503 before any stream output and succeeds", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) return new Response("busy", { status: 503 });
      return sseResponse(sse([textChunk("ok", "stop")]));
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const deltas: string[] = [];
    const pending = adapter.generateStream(messages, tools, (t) => deltas.push(t));
    await vi.advanceTimersByTimeAsync(1_000);
    const msg = await pending;
    expect(msg.content).toBe("ok");
    expect(deltas).toEqual(["ok"]);
    expect(calls).toBe(2);
  });

  it("retries a stream that breaks before emitting output", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      if (calls === 1) {
        const broken = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("connection reset"));
          },
        });
        return new Response(broken, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return sseResponse(sse([textChunk("recovered", "stop")]));
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const deltas: string[] = [];
    const pending = adapter.generateStream(messages, tools, (t) => deltas.push(t));
    await vi.advanceTimersByTimeAsync(1_000);
    const msg = await pending;
    expect(msg.content).toBe("recovered");
    expect(deltas).toEqual(["recovered"]);
    expect(calls).toBe(2);
  });

  it("fails explicitly when a stream ends after partial output without a terminal marker", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return sseResponse(sse([textChunk("half")], false));
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error).toBeInstanceOf(StreamInterruptedError);
    expect(error.message).toContain("after partial output");
    expect(error.message).toContain("finish_reason or [DONE]");
    expect((error as StreamInterruptedError).partialOutput).toBe(true);
    expect(calls).toBe(1);
    expect(deltas).toEqual(["half"]);
  });

  it("does not retry or report success when the stream errors after partial output", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      const chunk = `data: ${JSON.stringify(textChunk("partial"))}\n\n`;
      let pulled = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          if (pulled === 1) controller.enqueue(new TextEncoder().encode(chunk));
          else controller.error(new Error("socket reset"));
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error).toBeInstanceOf(StreamInterruptedError);
    expect((error as StreamInterruptedError).partialOutput).toBe(true);
    expect(calls).toBe(1);
    expect(deltas).toEqual(["partial"]);
  });

  it("retries an empty stream that ends without a terminal marker, then fails boundedly", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return sseResponse("");
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const pending = adapter.generateStream(messages, tools, () => {});
    const caught = pending.catch((e) => e as Error);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;
    expect(error).toBeInstanceOf(StreamInterruptedError);
    expect((error as StreamInterruptedError).partialOutput).toBe(false);
    expect(calls).toBe(3);
  });
});

class StubAdapter implements ModelAdapter {
  calls = 0;
  feature: string | undefined;
  lastUsage: TokenUsage | undefined = undefined;
  constructor(
    private readonly label: string,
    private readonly behavior: {
      fail?: () => unknown;
      content?: string;
      usage?: TokenUsage;
      stream?: (onDelta: (text: string) => void) => Promise<Message>;
    } = {},
  ) {}

  get lastModel(): string {
    return this.label;
  }

  async generate(): Promise<Message> {
    this.calls += 1;
    this.lastUsage = this.behavior.usage;
    if (this.behavior.fail) throw this.behavior.fail();
    return { role: "assistant", content: this.behavior.content ?? `from-${this.label}` };
  }

  async generateStream(_m: Message[], _t: Tool[], onDelta: (text: string) => void): Promise<Message> {
    this.calls += 1;
    this.lastUsage = this.behavior.usage;
    if (this.behavior.stream) {
      return await this.behavior.stream(onDelta);
    }
    if (this.behavior.fail) throw this.behavior.fail();
    const content = this.behavior.content ?? `from-${this.label}`;
    onDelta(content);
    return { role: "assistant", content };
  }
}

function fallbackOf(primary: StubAdapter, backup: StubAdapter): FallbackModelAdapter {
  return new FallbackModelAdapter({
    targets: [
      { label: "primary", create: () => primary },
      { label: "backup", create: () => backup },
    ],
  });
}

describe("FallbackModelAdapter (AU-90)", () => {
  const primaryUsage: TokenUsage = { promptTokens: 11, completionTokens: 0, totalTokens: 11 };
  const backupUsage: TokenUsage = { promptTokens: 3, completionTokens: 2, totalTokens: 5 };

  it("switches after a transient failure and records reason and failed-attempt usage", async () => {
    const primary = new StubAdapter("primary", {
      fail: () => new ModelRequestError(503, "overloaded"),
      usage: primaryUsage,
    });
    const backup = new StubAdapter("backup", { content: "from-backup", usage: backupUsage });
    const adapter = fallbackOf(primary, backup);

    const msg = await adapter.generate(messages, tools);
    expect(msg.content).toBe("from-backup");
    expect(adapter.lastModel).toBe("backup");
    expect(adapter.lastUsage).toEqual(backupUsage);
    expect(adapter.drainAuditEvents()).toEqual([
      {
        type: "model_switch",
        from: "primary",
        to: "backup",
        reason: expect.stringContaining("503"),
        usage: primaryUsage,
      },
    ]);

    // Sticky: the next turn starts on the working fallback and does not hit the primary again.
    await adapter.generate(messages, tools);
    expect(primary.calls).toBe(1);
    expect(backup.calls).toBe(2);
    expect(adapter.drainAuditEvents()).toEqual([]);
  });

  it("does not fall back on a deterministic 400", async () => {
    const primary = new StubAdapter("primary", { fail: () => new ModelRequestError(400, "bad schema") });
    const backup = new StubAdapter("backup");
    const adapter = fallbackOf(primary, backup);
    const error = await failure(adapter.generate(messages, tools));
    expect(error.message).toContain("400");
    expect(error).not.toBeInstanceOf(ModelFallbackError);
    expect(backup.calls).toBe(0);
    expect(adapter.drainAuditEvents()).toEqual([]);
  });

  it("falls back on daily quota exhausted 429 (AU-160)", async () => {
    const primary = new StubAdapter("primary", {
      fail: () => new ModelRequestError(429, "今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次"),
    });
    const backup = new StubAdapter("backup", { content: "from-backup" });
    const adapter = fallbackOf(primary, backup);
    const msg = await adapter.generate(messages, tools);
    expect(msg.content).toBe("from-backup");
    expect(primary.calls).toBe(1);
    expect(backup.calls).toBe(1);
    expect(adapter.drainAuditEvents()).toHaveLength(1);
  });

  it("does not fall back on caller aborts", async () => {
    const primary = new StubAdapter("primary", {
      fail: () => Object.assign(new Error("aborted"), { name: "AbortError" }),
    });
    const backup = new StubAdapter("backup");
    const adapter = fallbackOf(primary, backup);
    const error = await failure(adapter.generate(messages, tools));
    expect(error.name).toBe("AbortError");
    expect(backup.calls).toBe(0);
  });

  it("keeps every original error when all models fail", async () => {
    const primary = new StubAdapter("primary", { fail: () => new ModelRequestError(503, "primary down") });
    const backup = new StubAdapter("backup", { fail: () => new ModelRequestError(502, "backup down") });
    const adapter = fallbackOf(primary, backup);
    const error = await failure(adapter.generate(messages, tools));
    expect(error).toBeInstanceOf(ModelFallbackError);
    const fallbackError = error as ModelFallbackError;
    expect(fallbackError.failures).toHaveLength(2);
    expect(error.message).toContain("503");
    expect(error.message).toContain("502");
    expect(adapter.drainAuditEvents()).toHaveLength(1);
  });

  it("does not fall back after partial stream output", async () => {
    const primary = new StubAdapter("primary", {
      stream: async (onDelta) => {
        onDelta("partial");
        throw new StreamInterruptedError("cut", true);
      },
    });
    const backup = new StubAdapter("backup", { content: "backup" });
    const adapter = fallbackOf(primary, backup);
    const deltas: string[] = [];
    const error = await failure(adapter.generateStream(messages, tools, (t) => deltas.push(t)));
    expect(error).toBeInstanceOf(StreamInterruptedError);
    expect(deltas).toEqual(["partial"]);
    expect(backup.calls).toBe(0);
    expect(adapter.drainAuditEvents()).toEqual([]);
  });

  it("propagates feature to adapters created lazily", async () => {
    const primary = new StubAdapter("primary", { fail: () => new ModelRequestError(503, "down") });
    const backup = new StubAdapter("backup");
    const adapter = fallbackOf(primary, backup);
    adapter.feature = "dream";
    await adapter.generate(messages, tools);
    expect(primary.feature).toBe("dream");
    expect(backup.feature).toBe("dream");
  });
});

describe("loop audit and side-effect safety (AU-90)", () => {
  it("logs model_switch with reason and usage plus final model on call and usage events", async () => {
    const primaryUsage: TokenUsage = { promptTokens: 4, completionTokens: 0, totalTokens: 4 };
    const backupUsage: TokenUsage = { promptTokens: 2, completionTokens: 1, totalTokens: 3 };
    const primary = new StubAdapter("primary", {
      fail: () => new ModelRequestError(503, "overloaded"),
      usage: primaryUsage,
    });
    const backup = new StubAdapter("backup", { content: "Done.", usage: backupUsage });
    const adapter = fallbackOf(primary, backup);
    const log = new InMemoryEventLog();
    const registry = new MapToolRegistry();
    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model: adapter,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 8000 },
      log,
    });

    expect(term.reason).toBe("completed");
    const switchEvent = log.events.find((e) => e.type === "model_switch");
    expect(switchEvent).toMatchObject({
      type: "model_switch",
      from: "primary",
      to: "backup",
      usage: primaryUsage,
    });
    expect(switchEvent && switchEvent.type === "model_switch" ? switchEvent.reason : "").toContain("503");

    const callEvent = log.events.find((e) => e.type === "model_call" && e.ok);
    expect(callEvent).toMatchObject({ type: "model_call", ok: true, model: "backup" });
    const usageEvent = log.events.find((e) => e.type === "usage");
    expect(usageEvent).toMatchObject({ type: "usage", model: "backup", usage: backupUsage });
    // Audit events never leak into the model-facing conversation.
    expect(log.replayMessages().map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("retries a model request without executing a tool call twice", async () => {
    let fetchCalls = 0;
    const fetchImpl = (async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return new Response("busy", { status: 503 });
      if (fetchCalls === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "tool_calls",
                message: {
                  content: "",
                  tool_calls: [{ id: "call_1", function: { name: "count", arguments: "{}" } }],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "done" } }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const adapter = new OpenAIAdapter(config, fetchImpl);
    let toolRuns = 0;
    const registry = new MapToolRegistry();
    registry.register({
      name: "count",
      description: "increment a counter",
      inputSchema: { type: "object" },
      dangerLevel: 0,
      async execute() {
        toolRuns += 1;
        return { ok: true, output: String(toolRuns), truncated: false };
      },
    });
    const log = new InMemoryEventLog();
    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model: adapter,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 8000 },
      log,
    });
    expect(term.reason).toBe("completed");
    expect(fetchCalls).toBe(3);
    expect(toolRuns).toBe(1);
    expect(log.events.filter((e) => e.type === "tool_intent")).toHaveLength(1);
  });
});

describe("Retry-After cooldown honoring (AU-155)", () => {
  it("honors multi-minute Retry-After seconds up to the 10-minute ceiling", () => {
    expect(retryAfterMsFromResponse(new Response("slow", { status: 429, headers: { "retry-after": "298" } }))).toBe(298_000);
    expect(retryAfterMsFromResponse(new Response("slow", { status: 429, headers: { "retry-after": "3600" } }))).toBe(MAX_RETRY_AFTER_MS);
    expect(MAX_RETRY_AFTER_MS).toBe(600_000);
  });

  it("honors HTTP-date Retry-After beyond one minute and ignores past dates", () => {
    const future = new Date(Date.now() + 120_000).toUTCString();
    const ms = retryAfterMsFromResponse(new Response("slow", { status: 429, headers: { "retry-after": future } }));
    expect(ms).toBeDefined();
    expect(ms!).toBeGreaterThanOrEqual(118_000);
    expect(ms!).toBeLessThanOrEqual(120_000);
    const past = new Date(Date.now() - 5_000).toUTCString();
    expect(retryAfterMsFromResponse(new Response("slow", { status: 429, headers: { "retry-after": past } }))).toBeUndefined();
  });

  it("sleeps the full Retry-After instead of firing wasted 60s retries inside a 5-minute cooldown", async () => {
    vi.useFakeTimers();
    let calls = 0;
    let cooldownUntil: number | undefined;
    const fetchImpl = (async () => {
      const now = Date.now();
      if (cooldownUntil === undefined) {
        cooldownUntil = now + 298_000;
        return new Response("rate limited", { status: 429, headers: { "retry-after": "298" } });
      }
      if (now < cooldownUntil) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": String(Math.ceil((cooldownUntil - now) / 1000)) },
        });
      }
      calls += 1;
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    // Count every HTTP call including 429s.
    let httpCalls = 0;
    const wrappedFetch = (async (...args: Parameters<typeof fetch>) => {
      httpCalls += 1;
      return (fetchImpl as (...a: Parameters<typeof fetch>) => Promise<Response>)(...args);
    }) as typeof fetch;

    const adapter = new OpenAIAdapter(config, wrappedFetch);
    const pending = adapter.generate(messages, tools);
    // At 60s / 120s / 240s the OLD 60s-capped code would already have made extra 429 attempts.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(httpCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(httpCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(58_000); // t = 298s, cooldown over
    const msg = await pending;
    expect(msg.content).toBe("ok");
    expect(calls).toBe(1);
    expect(httpCalls).toBe(2);
  });

  it("still wakes immediately from a long Retry-After sleep on caller abort", async () => {
    vi.useFakeTimers();
    let httpCalls = 0;
    const fetchImpl = (async () => {
      httpCalls += 1;
      return new Response("rate limited", { status: 429, headers: { "retry-after": "298" } });
    }) as typeof fetch;
    const controller = new AbortController();
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const pending = adapter.generate(messages, tools, controller.signal);
    const caught = failure(pending);
    await vi.advanceTimersByTimeAsync(10_000);
    controller.abort();
    const err = await caught;
    expect(httpCalls).toBe(1);
    expect(err).not.toBeInstanceOf(ModelRequestError);
  });
});

describe("Daily quota exhausted fast fail (AU-160)", () => {
  it("does not retry a daily-quota 429 despite a long Retry-After", async () => {
    let httpCalls = 0;
    const body = JSON.stringify({
      error: {
        message: "今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次，请于 01:03:06 后重试。",
        type: "rate_limit_exceeded",
        code: "rate_limit_exceeded",
      },
    });
    const fetchImpl = (async () => {
      httpCalls += 1;
      return new Response(body, { status: 429, headers: { "retry-after": "298" } });
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const err = await failure(adapter.generate(messages, tools));
    expect(httpCalls).toBe(1);
    expect(err).toBeInstanceOf(ModelRequestError);
    expect((err as ModelRequestError).status).toBe(429);
    expect((err as ModelRequestError).retryAfterMs).toBe(298_000);
    expect(classifyModelFailure(err)).toMatchObject({
      kind: "quota_exhausted",
      retryable: false,
      fallbackEligible: true,
    });
  });
});

describe("5xx gateway wave resilience (AU-156)", () => {
  it("survives a ~1.5s upstream 500 wave within the same 3-attempt budget (old 0.75s window failed)", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    let httpCalls = 0;
    const fetchImpl = (async () => {
      httpCalls += 1;
      if (Date.now() - start < 1_500) {
        return new Response("upstream overloaded", { status: 500 });
      }
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "recovered" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    const adapter = new OpenAIAdapter(config, fetchImpl);
    const pending = adapter.generate(messages, tools);
    await vi.advanceTimersByTimeAsync(1_500);
    const msg = await pending;
    expect(msg.content).toBe("recovered");
    expect(httpCalls).toBe(3); // t=0 (500), t=0.5s (500), t=1.5s (200)
  });

  it("keeps three-attempt bounds for 5xx and other transient errors (429 stays six)", () => {
    expect(maxAttemptsFor(new ModelRequestError(500, "internal"))).toBe(3);
    expect(maxAttemptsFor(new ModelRequestError(503, "unavailable"))).toBe(3);
    expect(maxAttemptsFor(new ModelRequestError(408, "timeout"))).toBe(3);
    expect(maxAttemptsFor(new ModelRequestError(429, "rate"))).toBe(6);
  });
});
