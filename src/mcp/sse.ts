import type {
  JsonRpcId,
  McpNotification,
  McpNotificationHandler,
  McpRequest,
  McpRequestOptions,
  McpResponse,
  McpServerRequest,
  McpServerRequestHandler,
} from "./types.js";
import { abortReasonText, mcpAbortError } from "./cancel.js";
import { McpServerRequestTracker } from "./server-requests.js";
import { LEGACY_PROTOCOL_VERSION } from "./client.js";
import type { McpTransport } from "./stdio.js";

/**
 * Legacy MCP SSE transport (2024-11-05): a long-lived GET opens an SSE stream;
 * the first `endpoint` event tells the client where to POST JSON-RPC messages,
 * and responses arrive as `message` events on that same GET stream.
 *
 * A dropped stream reconnects automatically: the new GET carries the
 * `Last-Event-ID` of the last event received so the server can replay any
 * responses lost in flight. Requests and notifications that arrive while the
 * stream is down are queued and POSTed once the endpoint is announced again;
 * requests that were already POSTed keep waiting for their (replayed) response.
 * The server's SSE `retry:` field sets the backoff base, and every delay gets
 * bounded random jitter. `close()` stops all reconnection.
 *
 * Like the Streamable HTTP transport, the URL is trusted user configuration
 * and is not routed through the SSRF guard for model-supplied fetches.
 */

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RECONNECT_DELAY_MS = 100;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 5_000;
const DEFAULT_JITTER_RATIO = 0.2;

export interface SseMcpOptions {
  timeoutMs?: number;
  /** Base delay before re-opening a dropped stream; doubled on consecutive failures. */
  reconnectDelayMs?: number;
  /** Cap for the exponential reconnect backoff (before jitter). */
  maxReconnectDelayMs?: number;
  /** Random jitter ratio around each delay, 0..1 (default 0.2; 0 disables). */
  jitterRatio?: number;
  /** Test seam for deterministic jitter; must return a value in [0, 1]. */
  random?: () => number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Serialized JSON-RPC request, kept so a queued request can be posted later. */
  req: string;
  /** Whether the request has been POSTed at least once; only unposted ones re-post on reconnect. */
  posted: boolean;
}

interface PendingNotification {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Serialized JSON-RPC notification, posted once an endpoint is available. */
  body: string;
}

export class SseMcpTransport implements McpTransport {
  readonly defaultProtocolVersion = LEGACY_PROTOCOL_VERSION;
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private protocolVersion: string | undefined;
  private readonly reconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly jitterRatio: number;
  private readonly random: () => number;
  private endpoint: string | undefined;
  private startPromise?: Promise<void>;
  private closed = false;
  private failure?: Error;
  private started = false;
  private lastEventId?: string;
  private serverRetryMs: number | undefined;
  private reconnectAttempt = 0;
  private streamController: AbortController | undefined;
  private startResolve: (() => void) | undefined;
  private startReject: ((err: Error) => void) | undefined;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, Pending>();
  private readonly pendingNotifications: PendingNotification[] = [];
  private readonly postControllers = new Set<AbortController>();
  private lineBuffer = "";
  private eventName = "";
  private eventId = "";
  private dataLines: string[] = [];
  private notificationHandler?: McpNotificationHandler;
  private requestHandler?: McpServerRequestHandler;
  private readonly serverRequests = new McpServerRequestTracker(() => this.requestHandler);

  constructor(url: string, headers: Record<string, string> = {}, options: SseMcpOptions = {}) {
    this.url = url;
    this.headers = headers;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    this.jitterRatio = Math.min(1, Math.max(0, options.jitterRatio ?? DEFAULT_JITTER_RATIO));
    this.random = options.random ?? Math.random;
  }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  setNotificationHandler(handler: McpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  setRequestHandler(handler: McpServerRequestHandler): void {
    this.requestHandler = handler;
  }

  start(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    if (this.closed) return Promise.reject(new Error("MCP SSE transport closed"));
    let parsed: URL;
    try {
      parsed = new URL(this.url);
    } catch {
      return Promise.reject(new Error(`MCP SSE url is not a valid URL: ${this.url}`));
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return Promise.reject(new Error(`MCP SSE url must be http(s): ${this.url}`));
    }
    const controller = new AbortController();
    this.streamController = controller;
    this.startPromise = new Promise<void>((resolve, reject) => {
      this.startResolve = resolve;
      this.startReject = reject;
      this.startTimer = setTimeout(() => {
        this.fail(new Error(`MCP SSE endpoint was not announced within ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      this.startTimer.unref?.();
      void this.openStream(controller);
    });
    return this.startPromise;
  }

  async request(method: string, params?: unknown, options?: McpRequestOptions): Promise<unknown> {
    if (this.closed) throw new Error("MCP SSE transport closed");
    if (this.failure) throw this.failure;
    if (!this.startPromise) throw new Error("MCP SSE transport not started");
    const signal = options?.signal;
    if (signal?.aborted) throw mcpAbortError("SSE", method);
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    const body = JSON.stringify(req);
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        cleanup();
        if (entry.posted) this.sendCancelled(id, abortReasonText(signal?.reason));
        reject(mcpAbortError("SSE", method));
      };
      timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        this.sendCancelled(id, "request timed out");
        entry.reject(new Error(`MCP SSE request "${method}" timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value: unknown) => {
          cleanup();
          resolve(value);
        },
        reject: (err: Error) => {
          cleanup();
          reject(err);
        },
        timer,
        req: body,
        posted: false,
      });
      if (signal?.aborted) {
        this.pending.delete(id);
        cleanup();
        reject(mcpAbortError("SSE", method));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      void this.dispatchRequest(id, body).catch((err: unknown) => {
        this.rejectPending(id, err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private sendCancelled(requestId: JsonRpcId, reason: string): void {
    if (this.closed || this.failure !== undefined) return;
    try {
      void this.notify("notifications/cancelled", { requestId, reason }).catch(() => {
        // Best-effort cancellation must not mask the timeout error.
      });
    } catch {
      // Best-effort cancellation must not mask the timeout error.
    }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) throw new Error("MCP SSE transport closed");
    if (this.failure) throw this.failure;
    if (!this.startPromise) throw new Error("MCP SSE transport not started");
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    const body = JSON.stringify(msg);
    if (this.endpoint !== undefined) {
      await this.post(body);
      return;
    }
    // Start in progress or reconnecting: queue and POST once the endpoint returns.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pendingNotifications.findIndex((entry) => entry.timer === timer);
        if (idx >= 0) this.pendingNotifications.splice(idx, 1);
        reject(new Error(`MCP SSE notification "${method}" timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      timer.unref?.();
      this.pendingNotifications.push({ resolve, reject, timer, body });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.rejectOutstanding(new Error("MCP SSE transport closed"));
  }

  private async openStream(controller: AbortController): Promise<void> {
    try {
      const headers: Record<string, string> = {
        accept: "text/event-stream",
        ...this.headers,
        ...this.protocolVersionHeader(),
      };
      if (this.lastEventId !== undefined) headers["last-event-id"] = this.lastEventId;
      const res = await fetch(this.url, { method: "GET", headers, signal: controller.signal });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`MCP SSE request failed with status ${String(res.status)}: ${truncate(text)}`);
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("text/event-stream")) {
        throw new Error(
          `MCP SSE endpoint did not return text/event-stream (got ${contentType || "no content type"})`,
        );
      }
      const reader = res.body?.getReader();
      if (!reader) throw new Error("MCP SSE response had an empty body");
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) this.consume(decoder.decode(value, { stream: true }));
      }
      const tail = decoder.decode();
      if (tail) this.consume(tail);
      throw new Error("MCP SSE stream closed");
    } catch (err) {
      if (this.closed || this.failure !== undefined) return;
      this.onStreamLost(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** A dropped stream reconnects after a connection was established; a first failure is fatal. */
  private onStreamLost(error: Error): void {
    if (this.closed || this.failure !== undefined) return;
    if (!this.started) {
      this.fail(error);
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.failure !== undefined) return;
    this.endpoint = undefined;
    this.streamController?.abort();
    this.streamController = undefined;
    this.resetParser();
    const baseDelay = this.serverRetryMs ?? this.reconnectDelayMs;
    const delay = sseReconnectDelay(
      baseDelay,
      this.reconnectAttempt,
      this.maxReconnectDelayMs,
      this.jitterRatio,
      this.random,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.closed || this.failure !== undefined) return;
      const controller = new AbortController();
      this.streamController = controller;
      void this.openStream(controller);
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private resetParser(): void {
    this.lineBuffer = "";
    this.eventName = "";
    this.eventId = "";
    this.dataLines = [];
  }

  private consume(chunk: string): void {
    this.lineBuffer += chunk;
    let idx = this.lineBuffer.indexOf("\n");
    while (idx >= 0) {
      let line = this.lineBuffer.slice(0, idx);
      this.lineBuffer = this.lineBuffer.slice(idx + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.onLine(line);
      idx = this.lineBuffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    if (line === "") {
      this.dispatchEvent();
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.eventName = value;
    else if (field === "id") this.eventId = value;
    else if (field === "data") this.dataLines.push(value);
    else if (field === "retry" && /^\d+$/.test(value)) this.serverRetryMs = Number(value);
  }

  private dispatchEvent(): void {
    const name = this.eventName || "message";
    const data = this.dataLines.join("\n").trim();
    const id = this.eventId;
    this.eventName = "";
    this.eventId = "";
    this.dataLines = [];
    if (id !== "") this.lastEventId = id;
    if (data === "") return;
    if (name === "endpoint") {
      this.onEndpoint(data);
      return;
    }
    if (name === "message") this.onMessage(data);
  }

  private onEndpoint(data: string): void {
    if (this.closed || this.failure !== undefined) return;
    let endpoint: URL;
    try {
      endpoint = new URL(data, this.url);
    } catch {
      this.fail(new Error(`MCP SSE endpoint event carried an invalid URL: ${data}`));
      return;
    }
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
      this.fail(new Error(`MCP SSE endpoint must be http(s): ${data}`));
      return;
    }
    this.endpoint = endpoint.toString();
    this.reconnectAttempt = 0;
    if (!this.started) {
      this.started = true;
      const resolve = this.startResolve;
      this.clearStart();
      resolve?.();
    }
    this.flushQueued();
  }

  private onMessage(data: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const raw of messages) this.onIncoming(raw);
  }

  private onIncoming(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const candidate = raw as { method?: unknown; id?: unknown; params?: unknown };
    if (typeof candidate.method === "string") {
      if (typeof candidate.id === "number" || typeof candidate.id === "string") {
        this.handleServerRequest({
          id: candidate.id,
          method: candidate.method,
          ...(candidate.params !== undefined ? { params: candidate.params } : {}),
        });
      } else {
        const notification = raw as McpNotification;
        this.serverRequests.cancelFromNotification(notification);
        this.notificationHandler?.(notification);
      }
      return;
    }
    const msg = raw as Partial<McpResponse> & { id?: unknown };
    if (typeof msg.id !== "number" && typeof msg.id !== "string") return;
    if (!("result" in msg) && !("error" in msg)) return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve((msg as McpResponse).result);
  }

  private handleServerRequest(request: McpServerRequest): void {
    this.serverRequests.track(request, (response) => {
      if (this.closed || this.failure !== undefined) return;
      void this.post(JSON.stringify(response)).catch(() => {
        // A server-initiated request during reconnect may lose its response;
        // the stream itself remains healthy and other messages still flow.
      });
    });
  }

  /** POST a request now if the endpoint is available; otherwise leave it queued for reconnect. */
  private async dispatchRequest(id: JsonRpcId, body: string): Promise<void> {
    if (this.endpoint === undefined) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    entry.posted = true;
    await this.post(body);
  }

  /** Re-POST requests and notifications that were queued while the stream was down. */
  private flushQueued(): void {
    for (const [id, entry] of [...this.pending]) {
      if (entry.posted) continue;
      void this.dispatchRequest(id, entry.req).catch((err: unknown) => {
        this.rejectPending(id, err instanceof Error ? err : new Error(String(err)));
      });
    }
    const notifications = this.pendingNotifications.splice(0);
    for (const entry of notifications) {
      clearTimeout(entry.timer);
      void this.post(entry.body).then(
        () => entry.resolve(),
        (err: unknown) => entry.reject(err instanceof Error ? err : new Error(String(err))),
      );
    }
  }

  private rejectPending(id: JsonRpcId, err: Error): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(err);
  }

  private async post(body: string): Promise<void> {
    const endpoint = this.endpoint;
    if (endpoint === undefined) throw new Error("MCP SSE endpoint is not available");
    const controller = new AbortController();
    this.postControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...this.headers,
          ...this.protocolVersionHeader(),
        },
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`MCP SSE message POST failed with status ${String(res.status)}: ${truncate(text)}`);
      }
      await res.text().catch(() => "");
    } catch (err) {
      if (controller.signal.aborted) {
        if (this.failure) throw this.failure;
        if (this.closed) throw new Error("MCP SSE transport closed");
        throw new Error(`MCP SSE message POST timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      this.postControllers.delete(controller);
    }
  }

  private protocolVersionHeader(): Record<string, string> {
    return this.protocolVersion !== undefined && this.protocolVersion >= "2025-06-18"
      ? { "mcp-protocol-version": this.protocolVersion }
      : {};
  }

  private clearStart(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = undefined;
    this.startResolve = undefined;
    this.startReject = undefined;
  }

  private rejectOutstanding(err: Error): void {
    this.serverRequests.abortAll(err.message);
    if (this.startReject) {
      const reject = this.startReject;
      this.clearStart();
      reject(err);
    }
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    const notifications = this.pendingNotifications.splice(0);
    for (const entry of notifications) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    for (const controller of this.postControllers) controller.abort();
    this.postControllers.clear();
    this.streamController?.abort();
    this.streamController = undefined;
  }

  private fail(err: Error): void {
    if (this.failure === undefined) this.failure = err;
    this.rejectOutstanding(err);
  }
}

/**
 * Exponential reconnect delay with a cap and bounded random jitter.
 * `attempt` is zero-based; `jitterRatio` 0.2 yields ±20% around the capped
 * exponential delay. Exported so deterministic tests can pin the bounds.
 */
export function sseReconnectDelay(
  baseMs: number,
  attempt: number,
  maxMs: number,
  jitterRatio: number,
  random: () => number = Math.random,
): number {
  const ratio = Math.min(1, Math.max(0, jitterRatio));
  const base = Math.max(0, baseMs);
  const capped = Math.min(base * 2 ** Math.min(Math.max(0, attempt), 16), Math.max(0, maxMs));
  const sample = Math.min(1, Math.max(0, random()));
  const jitter = 1 - ratio + ratio * 2 * sample;
  return Math.max(0, Math.round(capped * jitter));
}

function truncate(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
