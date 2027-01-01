import type { Message, TokenUsage, Tool, ToolCall } from "../types.js";
import type { ModelAdapter } from "./adapter.js";
import { parseUsage } from "./usage.js";
import { describeError } from "../loop/errors.js";
import {
  ModelRequestError,
  ModelTimeoutError,
  StreamInterruptedError,
  isRetryableFailure,
  maxAttemptsFor,
  retryAfterMsFromResponse,
  retryDelayMs,
} from "./resilience.js";

export { ModelRequestError, ModelTimeoutError, StreamInterruptedError } from "./resilience.js";

export interface OpenAIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Chat endpoint path; default "/chat/completions". */
  chatPath?: string;
  /**
   * Ask for usage on streaming responses (`stream_options.include_usage`).
   * On by default: without it a streamed turn reports no tokens at all, which
   * makes every cost question unanswerable. A gateway that rejects the field is
   * detected once and the call is retried without it — the answer still
   * arrives, only the token count is lost. `false` turns the ask off.
   */
  includeStreamUsage?: boolean;
  /**
   * Cap on one chat request, streaming the body included. Default
   * `DEFAULT_REQUEST_TIMEOUT_MS`; 0 disables it. Without a deadline a stalled
   * upstream hangs the turn, and the run with it.
   */
  requestTimeoutMs?: number;
  /**
   * Optional deadline for the first response activity: first streaming output
   * (text or tool-call delta) or a complete non-streaming response. When it
   * fires, retry/fallback can kick in long before the overall request timeout.
   * Absent means the overall deadline is the only bound.
   */
  firstResponseTimeoutMs?: number;
  /**
   * Optional streaming inactivity deadline: reset on every response chunk and
   * abort when the gap exceeds this value. Catches a stream that went silent
   * after partial output; once output exists retry/fallback is intentionally
   * not attempted, but the turn fails fast instead of hanging to requestTimeoutMs.
   */
  streamIdleTimeoutMs?: number;
}

/**
 * Deliberately above undici's own 300s idle limits: a request that used to
 * fail still fails the same way and sooner, and this only stops one that
 * would otherwise never return.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 600_000;

interface OpenAIToolCallChunk {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface OpenAIMessage {
  content?: string | null;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
}

interface OpenAIChoice {
  finish_reason?: string | null;
  message?: OpenAIMessage;
  delta?: { content?: string | null; tool_calls?: OpenAIToolCallChunk[] };
}

interface AccToolCall {
  id: string;
  name: string;
  args: string;
}

/** OpenAI wire shape for outgoing messages (snake_case, JSON-string arguments). */
interface WireMessage {
  role: Message["role"];
  content: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

/**
 * Internal `Message` uses camelCase (`toolCalls` / `toolCallId`); the OpenAI
 * protocol expects `tool_calls` / `tool_call_id` with JSON-string arguments.
 * Sending the internal shape makes strict gateways (e.g. Ark Plan routing
 * `ark-code-latest`) reject follow-up turns with `tool_call_id is not found`.
 */
function toWireMessages(messages: Message[]): WireMessage[] {
  return messages.map((m) => {
    const wire: WireMessage = { role: m.role, content: m.content };
    if (m.toolCalls && m.toolCalls.length > 0) {
      wire.tool_calls = m.toolCalls.map((c) => ({
        id: c.id,
        type: "function" as const,
        function: { name: c.name, arguments: JSON.stringify(c.arguments) },
      }));
    }
    if (m.role === "tool" && m.toolCallId !== undefined) {
      wire.tool_call_id = m.toolCallId;
    }
    return wire;
  });
}

function parseToolCalls(list: Array<{ id?: string; function?: { name?: string; arguments?: string } }> | undefined): ToolCall[] {
  return (list ?? []).flatMap((tc) => {
    if (!tc.id || !tc.function?.name || !tc.function.arguments) return [];
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(tc.function.arguments) as Record<string, unknown>;
    } catch {
      args = {};
    }
    return [{ id: tc.id, name: tc.function.name, arguments: args }];
  });
}

/** An HTTP failure that keeps the status and Retry-After on the error object. */
function httpFailure(res: Response, detail: string): ModelRequestError {
  const retryAfterMs = retryAfterMsFromResponse(res);
  return new ModelRequestError(res.status, detail, retryAfterMs !== undefined ? { retryAfterMs } : {});
}

/** A 200 response whose body cannot drive a turn; still a failed call. */
function protocolFailure(detail: string): ModelRequestError {
  return new ModelRequestError(200, detail);
}

/** Sleep, but reject early when the caller's signal fires. */
function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason ?? new Error("aborted"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface AttemptWatch {
  signal?: AbortSignal;
  markFirstResponse: () => void;
  noteActivity: () => void;
  cleanup: () => void;
  wrapFailure: (error: unknown, caller?: AbortSignal) => unknown;
}

export class OpenAIAdapter implements ModelAdapter {
  private config: OpenAIConfig;
  private fetchImpl: typeof fetch;
  private usage: TokenUsage | undefined;
  /** Cleared for good the first time a gateway refuses `stream_options`. */
  private streamUsage: boolean;

  constructor(config: OpenAIConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.streamUsage = config.includeStreamUsage !== false;
  }

  get lastUsage(): TokenUsage | undefined {
    return this.usage;
  }

  get lastModel(): string {
    return this.config.model;
  }

  async generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message> {
    this.usage = undefined;
    let attempts = 0;
    for (;;) {
      const watch = this.attemptWatch(signal);
      try {
        const res = await this.fetchImpl(
          this.chatUrl(),
          this.requestInit(messages, tools, false, watch.signal),
        );
        if (!res.ok) throw httpFailure(res, await res.text());
        let data: { choices?: OpenAIChoice[]; usage?: unknown };
        try {
          data = (await res.json()) as { choices?: OpenAIChoice[]; usage?: unknown };
        } catch (err) {
          throw protocolFailure(`invalid JSON response: ${err instanceof Error ? err.message : String(err)}`);
        }
        watch.markFirstResponse();
        const usage = parseUsage(data.usage);
        if (usage) this.usage = usage;
        const choice = data.choices?.[0];
        const m = choice?.message;
        if (!m) throw protocolFailure("model returned no message");

        const msg: Message = { role: "assistant", content: m.content ?? "" };
        if (choice?.finish_reason) msg.finishReason = choice.finish_reason;
        const toolCalls = parseToolCalls(m.tool_calls);
        if (toolCalls.length > 0) msg.toolCalls = toolCalls;
        watch.cleanup();
        return msg;
      } catch (raw) {
        watch.cleanup();
        const error = raw instanceof ModelTimeoutError ? raw : watch.wrapFailure(raw, signal);
        if (!this.shouldRetry(error, attempts, signal)) throw error;
        attempts += 1;
        await sleepMs(retryDelayMs(error, attempts - 1), signal);
      }
    }
  }

  async generateStream(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message> {
    this.usage = undefined;
    let attempts = 0;
    for (;;) {
      const watch = this.attemptWatch(signal, this.config.streamIdleTimeoutMs);
      let partialOutput = false;
      try {
        let res = await this.fetchImpl(
          this.chatUrl(),
          this.requestInit(messages, tools, true, watch.signal, this.streamUsage),
        );
        if (!res.ok) {
          const detail = await res.text();
          // The request failed before any output, so one retry is safe. A gateway
          // that does not know `stream_options` still answers without it.
          if (this.streamUsage && res.status === 400 && /stream_options|include_usage/i.test(detail)) {
            this.streamUsage = false;
            res = await this.fetchImpl(
              this.chatUrl(),
              this.requestInit(messages, tools, true, watch.signal, false),
            );
            if (!res.ok) throw httpFailure(res, await res.text());
          } else {
            throw httpFailure(res, detail);
          }
        }
        if (!res.body) throw protocolFailure("streaming response has no body");

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let content = "";
        let finishReason: string | undefined;
        let doneSeen = false;
        const acc = new Map<number, AccToolCall>();

        for (;;) {
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try {
            chunk = await reader.read();
          } catch (readError) {
            const wrapped = watch.wrapFailure(readError, signal);
            if (wrapped instanceof ModelTimeoutError || (wrapped as Error).name === "AbortError") throw wrapped;
            throw new StreamInterruptedError(
              describeError(readError),
              partialOutput,
              readError,
            );
          }
          if (chunk.done) break;
          watch.noteActivity();
          buffer += decoder.decode(chunk.value, { stream: true });
          let idx = buffer.indexOf("\n\n");
          while (idx >= 0) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            this.consumeSseFrame(
              frame,
              (text) => {
                if (text !== "") partialOutput = true;
                onDelta(text);
              },
              (text) => {
                content += text;
              },
              (reason) => {
                finishReason = reason;
                watch.markFirstResponse();
              },
              () => {
                doneSeen = true;
                watch.markFirstResponse();
              },
              () => {
                partialOutput = true;
                watch.markFirstResponse();
              },
              acc,
            );
            idx = buffer.indexOf("\n\n");
          }
        }
        if (!finishReason && !doneSeen) {
          throw new StreamInterruptedError(
            "response ended before finish_reason or [DONE]",
            partialOutput,
          );
        }

        const toolCalls: ToolCall[] = [...acc.values()].flatMap((e) => {
          if (!e.id || !e.name) return [];
          let args: Record<string, unknown>;
          try {
            args = JSON.parse(e.args) as Record<string, unknown>;
          } catch {
            args = {};
          }
          return [{ id: e.id, name: e.name, arguments: args }];
        });

        const msg: Message = { role: "assistant", content };
        if (finishReason) msg.finishReason = finishReason;
        if (toolCalls.length > 0) msg.toolCalls = toolCalls;
        watch.cleanup();
        return msg;
      } catch (raw) {
        watch.cleanup();
        const error =
          raw instanceof StreamInterruptedError || raw instanceof ModelTimeoutError
            ? raw
            : watch.wrapFailure(raw, signal);
        // Once text/tool deltas reached the caller, replaying the request would
        // duplicate visible output; fail explicitly instead of retrying.
        if (!partialOutput && this.shouldRetry(error, attempts, signal)) {
          attempts += 1;
          await sleepMs(retryDelayMs(error, attempts - 1), signal);
          continue;
        }
        throw error;
      }
    }
  }

  /**
   * Whether one more attempt is allowed. 429 gets six attempts (about 60s of
   * backoff without Retry-After), except daily-quota-exhausted 429s
   * (`quota_exhausted`), which fail on the first try so fallback chains can
   * switch models without sleeping through the rest of the day; other
   * transient failures get three (5xx sleeps 500ms/1s, others 250ms/500ms);
   * caller aborts never retry.
   */
  private shouldRetry(error: unknown, attempts: number, signal?: AbortSignal): boolean {
    if (signal?.aborted) return false;
    if (!isRetryableFailure(error)) return false;
    const maxAttempts = Math.min(maxAttemptsFor(error), 6);
    return attempts + 1 < maxAttempts;
  }

  /**
   * Race the caller's abort against the overall deadline and the optional
   * first-response deadline. The first-response timer is cleared as soon as
   * streaming output arrives (or a complete non-streaming response is parsed),
   * so a long but healthy stream is still bounded only by the overall timeout.
   */
  private attemptWatch(caller?: AbortSignal, streamIdleMs?: number): AttemptWatch {
    const overallMs = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const overall = overallMs > 0 ? AbortSignal.timeout(overallMs) : undefined;
    const firstMs = this.config.firstResponseTimeoutMs;
    let firstExpired = false;
    let firstTimer: ReturnType<typeof setTimeout> | undefined;
    let firstController: AbortController | undefined;
    if (firstMs !== undefined && firstMs > 0) {
      firstController = new AbortController();
      firstTimer = setTimeout(() => {
        firstExpired = true;
        firstController?.abort(new Error("first response timeout"));
      }, firstMs);
    }
    let idleExpired = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const idleController =
      streamIdleMs !== undefined && streamIdleMs > 0 ? new AbortController() : undefined;
    const armIdle = (): void => {
      if (!idleController || streamIdleMs === undefined) return;
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleExpired = true;
        idleController.abort(new Error("stream idle timeout"));
      }, streamIdleMs);
    };
    armIdle();
    const signals: AbortSignal[] = [];
    if (caller) signals.push(caller);
    if (overall) signals.push(overall);
    if (firstController) signals.push(firstController.signal);
    if (idleController) signals.push(idleController.signal);
    const signal = signals.length === 0 ? undefined : signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    const clear = (): void => {
      if (firstTimer !== undefined) {
        clearTimeout(firstTimer);
        firstTimer = undefined;
      }
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
    };
    return {
      ...(signal !== undefined ? { signal } : {}),
      markFirstResponse: () => {
        if (firstTimer !== undefined) {
          clearTimeout(firstTimer);
          firstTimer = undefined;
        }
      },
      noteActivity: armIdle,
      cleanup: clear,
      wrapFailure: (error, callerSignal) => {
        if (callerSignal?.aborted) return error;
        if (firstExpired && firstMs !== undefined) return new ModelTimeoutError(firstMs, error, "first_response");
        if (idleExpired && streamIdleMs !== undefined) return new ModelTimeoutError(streamIdleMs, error, "stream_idle");
        if (overall?.aborted) return new ModelTimeoutError(overallMs, error);
        return error;
      },
    };
  }

  private chatUrl(): string {
    return `${this.config.baseUrl}${this.config.chatPath ?? "/chat/completions"}`;
  }

  private requestInit(
    messages: Message[],
    tools: Tool[],
    stream: boolean,
    signal?: AbortSignal,
    includeUsage = false,
  ): RequestInit {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: toWireMessages(messages),
      tools: tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
      stream,
    };
    if (stream && includeUsage) {
      body.stream_options = { include_usage: true };
    }
    return {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.config.apiKey}` },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    };
  }

  private onUsage(usage: TokenUsage): void {
    this.usage = usage;
  }

  private consumeSseFrame(
    frame: string,
    onDelta: (text: string) => void,
    onContent: (text: string) => void,
    onFinish: (reason: string) => void,
    onDone: () => void,
    onOutput: () => void,
    acc: Map<number, AccToolCall>,
  ): void {
    for (const line of frame.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") {
        onDone();
        continue;
      }
      let chunk: { choices?: OpenAIChoice[]; usage?: unknown };
      try {
        chunk = JSON.parse(payload) as { choices?: OpenAIChoice[]; usage?: unknown };
      } catch {
        continue;
      }
      const usage = parseUsage(chunk.usage);
      if (usage) this.onUsage(usage);
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;
      if (delta?.content) {
        onOutput();
        onContent(delta.content);
        onDelta(delta.content);
      }
      for (const tc of delta?.tool_calls ?? []) {
        onOutput();
        const i = tc.index ?? 0;
        const entry = acc.get(i) ?? { id: "", name: "", args: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name = tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        acc.set(i, entry);
      }
      if (choice?.finish_reason) onFinish(choice.finish_reason);
    }
  }
}
