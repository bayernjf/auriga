import type { Message, TokenUsage, Tool, ToolCall } from "../types.js";
import type { ModelAdapter } from "./adapter.js";
import { parseUsage } from "./usage.js";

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
}

/**
 * Deliberately above undici's own 300s idle limits: a request that used to
 * fail still fails the same way and sooner, and this only stops one that
 * would otherwise never return.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 600_000;

/**
 * An upstream reply the provider refused. The status is part of the failure,
 * not just text in the message: usage accounting reports failed calls too, and
 * parsing the number back out of a human-readable string is how it gets lost.
 */
export class ModelRequestError extends Error {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(`model request failed: ${status} ${detail}`);
    this.name = "ModelRequestError";
    this.status = status;
  }
}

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

/** An HTTP failure that keeps the status on the error object. */
function httpFailure(status: number, detail: string): ModelRequestError {
  return new ModelRequestError(status, detail);
}

/** A 200 response whose body cannot drive a turn; still a failed call. */
function protocolFailure(detail: string): ModelRequestError {
  return new ModelRequestError(200, detail);
}

/**
 * Rate limiting is the one upstream rejection worth waiting out here: a free or
 * shared endpoint that throttles per minute recovers on its own. 5xx is left to
 * fail fast so callers keep their "report the real status, zero tokens" contract.
 */
function isRateLimited(status: number): boolean {
  return status === 429;
}

/** Backoff for a transient failure: honour `Retry-After`, else exponential 2s→4s→8s→16s. */
function backoffMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 60_000);
  }
  return Math.min(2_000 * 2 ** attempt, 30_000);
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

  async generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message> {
    const deadline = this.deadline(signal);
    this.usage = undefined;
    try {
      const res = await this.fetchWithRetry(
        this.chatUrl(),
        this.requestInit(messages, tools, false, deadline.signal),
        deadline.signal,
      );
      if (!res.ok) throw httpFailure(res.status, await res.text());
      const data = (await res.json()) as { choices?: OpenAIChoice[]; usage?: unknown };
      const usage = parseUsage(data.usage);
      if (usage) this.usage = usage;
      const choice = data.choices?.[0];
      const m = choice?.message;
      if (!m) throw protocolFailure("model returned no message");

      const msg: Message = { role: "assistant", content: m.content ?? "" };
      if (choice?.finish_reason) msg.finishReason = choice.finish_reason;
      const toolCalls = parseToolCalls(m.tool_calls);
      if (toolCalls.length > 0) msg.toolCalls = toolCalls;
      return msg;
    } catch (error) {
      throw this.wrapFailure(error, deadline, signal);
    }
  }

  async generateStream(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message> {
    const deadline = this.deadline(signal);
    this.usage = undefined;
    try {
      let res = await this.fetchWithRetry(
        this.chatUrl(),
        this.requestInit(messages, tools, true, deadline.signal, this.streamUsage),
        deadline.signal,
      );
      if (!res.ok) {
        const detail = await res.text();
        // The request failed before any output, so one retry is safe. A gateway
        // that does not know `stream_options` still answers without it.
        if (this.streamUsage && res.status === 400 && /stream_options|include_usage/i.test(detail)) {
          this.streamUsage = false;
          res = await this.fetchWithRetry(
            this.chatUrl(),
            this.requestInit(messages, tools, true, deadline.signal, false),
            deadline.signal,
          );
          if (!res.ok) throw httpFailure(res.status, await res.text());
        } else {
          throw httpFailure(res.status, detail);
        }
      }
      if (!res.body) throw protocolFailure("streaming response has no body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let content = "";
      let finishReason: string | undefined;
      const acc = new Map<number, AccToolCall>();

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          this.consumeSseFrame(frame, onDelta, (text) => {
            content += text;
          }, (reason) => {
            finishReason = reason;
          }, acc);
          idx = buffer.indexOf("\n\n");
        }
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
      return msg;
    } catch (error) {
      throw this.wrapFailure(error, deadline, signal);
    }
  }

  /**
   * Race the caller's abort against the request deadline; `expired` tells the
   * two apart afterwards, since both surface as an aborted signal.
   */
  private deadline(signal?: AbortSignal): { signal?: AbortSignal; expired: () => boolean } {
    const ms = this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (ms <= 0) return signal ? { signal, expired: () => false } : { expired: () => false };
    const timeout = AbortSignal.timeout(ms);
    return { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, expired: () => timeout.aborted };
  }

  /** Name the deadline when it ended the request; every other failure passes through untouched. */
  private wrapFailure(error: unknown, deadline: { expired: () => boolean }, caller?: AbortSignal): unknown {
    if (!deadline.expired() || caller?.aborted) return error;
    return new Error(`model request timed out after ${this.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS}ms`, { cause: error });
  }

  private chatUrl(): string {
    return `${this.config.baseUrl}${this.config.chatPath ?? "/chat/completions"}`;
  }

  /**
   * Fetch with a bounded retry on 429 rate limiting. A free or shared endpoint
   * that throttles is not a reason to fail a turn: wait out the window and try
   * again, up to a few times, so a run can crawl through a burst of 429s
   * instead of dying on the first one.
   */
  private async fetchWithRetry(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    const maxAttempts = 5;
    let res = await this.fetchImpl(url, init);
    for (let attempt = 0; attempt < maxAttempts - 1 && isRateLimited(res.status); attempt++) {
      await sleepMs(backoffMs(res, attempt), signal);
      res = await this.fetchImpl(url, init);
    }
    return res;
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
    acc: Map<number, AccToolCall>,
  ): void {
    for (const line of frame.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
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
        onContent(delta.content);
        onDelta(delta.content);
      }
      for (const tc of delta?.tool_calls ?? []) {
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
