import type {
  JsonRpcId,
  McpIncoming,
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
import { McpRpcError, modernHttpHeaders } from "./modern.js";
import type { McpStreamHandle, McpTransport } from "./stdio.js";

/**
 * Streamable HTTP transport for MCP (2025-03-26 and 2025-06-18): every JSON-RPC
 * message is a POST to one endpoint, answered with either `application/json`
 * (a single message) or `text/event-stream` (one or more messages). The session
 * id is carried in the `Mcp-Session-Id` header once the server hands one out,
 * and 2025-06-18+ also requires `MCP-Protocol-Version` on subsequent requests.
 *
 * The URL is user configuration (like a model base URL), so it is trusted and
 * not routed through the SSRF guard that protects model- or agent-supplied
 * fetch targets.
 */

const DEFAULT_TIMEOUT_MS = 30_000;

/** The server rejected a stateful session with 404; a new initialize is required. */
export class McpHttpSessionExpiredError extends Error {
  constructor() {
    super("MCP HTTP session expired (status 404); a new session must be initialized");
    this.name = "McpHttpSessionExpiredError";
  }
}

export interface StreamableHttpOptions {
  timeoutMs?: number;
  /** Base delay before reconnecting a dropped GET SSE stream (default 100ms, exponential cap 5s). */
  reconnectDelayMs?: number;
}

export class StreamableHttpMcpTransport implements McpTransport {
  readonly modernProbeStyle = "http" as const;
  private url: string;
  private headers: Record<string, string>;
  private timeoutMs: number;
  private protocolVersion: string | undefined;
  private sessionId: string | undefined;
  private modern = false;
  private closed = false;
  private nextId = 1;
  private readonly activeControllers = new Set<AbortController>();
  private notificationHandler?: McpNotificationHandler;
  private requestHandler?: McpServerRequestHandler;
  private readonly serverRequests = new McpServerRequestTracker(() => this.requestHandler);
  private notificationStarted = false;
  private notificationsUnsupported = false;
  private notificationGeneration = 0;
  private notificationController: AbortController | undefined;
  private notificationRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private notificationRetryResolve: (() => void) | undefined;
  private lastEventId: string | undefined;
  private reconnectDelayMs: number;

  constructor(url: string, headers: Record<string, string> = {}, options: StreamableHttpOptions = {}) {
    this.url = url;
    this.headers = headers;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 100;
  }

  async start(): Promise<void> {
    let parsed: URL;
    try {
      parsed = new URL(this.url);
    } catch {
      throw new Error(`MCP http url is not a valid URL: ${this.url}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`MCP http url must be http(s): ${this.url}`);
    }
  }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  /** Switch wire rules between session-based Streamable HTTP and 2026-07-28 stateless HTTP. */
  setModernMode(modern: boolean): void {
    this.modern = modern;
    if (modern) {
      this.sessionId = undefined;
      this.lastEventId = undefined;
      this.resetNotificationStream();
    }
  }

  setNotificationHandler(handler: McpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  setRequestHandler(handler: McpServerRequestHandler): void {
    this.requestHandler = handler;
  }

  /** Open the Streamable HTTP GET SSE stream after initialization. */
  openNotificationStream(): void {
    // 2026-07-28 removed the standalone HTTP GET endpoint in favor of
    // `subscriptions/listen` over a POST response stream.
    if (this.modern || this.closed || this.notificationsUnsupported || this.notificationStarted) return;
    this.notificationStarted = true;
    const generation = this.notificationGeneration;
    void this.runNotificationStream(generation);
  }

  async request(method: string, params?: unknown, options?: McpRequestOptions): Promise<unknown> {
    const signal = options?.signal;
    if (signal?.aborted) throw mcpAbortError("HTTP", method);
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    const message = await this.post(JSON.stringify(req), id, {
      ...(signal ? { signal } : {}),
      method,
      ...(this.modern ? { modernHeaders: modernHttpHeaders(method, params) } : {}),
    });
    if (!message) throw new Error(`MCP HTTP request "${method}" got no response`);
    if (message.error) {
      throw new McpRpcError(message.error.code, message.error.message, message.error.data);
    }
    return message.result;
  }

  notify(method: string, params?: unknown): Promise<void> {
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    return this.post(JSON.stringify(msg), undefined).then(() => undefined);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.serverRequests.abortAll("MCP HTTP transport closed");
    this.stopNotificationStream();
    for (const controller of this.activeControllers) controller.abort();
    this.activeControllers.clear();
    if (this.sessionId === undefined || this.modern) return;
    const deleteHeaders = this.requestHeaders();
    this.sessionId = undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      // MCP 2025-06-18 recommends explicitly terminating stateful sessions.
      // Servers may answer 405/404 (or be gone); cleanup stays best-effort.
      const res = await fetch(this.url, {
        method: "DELETE",
        headers: deleteHeaders,
        signal: controller.signal,
      });
      await res.body?.cancel();
    } catch {
      // Best-effort cleanup must not make close() fail.
    } finally {
      clearTimeout(timer);
    }
  }

  private requestHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...extra,
      ...(this.sessionId !== undefined && !this.modern ? { "mcp-session-id": this.sessionId } : {}),
      ...this.headers,
      ...(this.protocolVersion !== undefined && (this.modern || this.protocolVersion >= "2025-06-18")
        ? { "mcp-protocol-version": this.protocolVersion }
        : {}),
    };
  }

  /** POST one JSON-RPC message; `expectId` correlating to a response is optional for notifications. */
  private async post(
    body: string,
    expectId: JsonRpcId | undefined,
    requestOptions?: { signal?: AbortSignal; method?: string; modernHeaders?: Record<string, string> },
  ): Promise<McpResponse | undefined> {
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const signal = requestOptions?.signal;
    let timedOut = false;
    let callerAborted = false;
    const onAbort = (): void => {
      callerAborted = true;
      controller.abort();
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      const hadSession = this.sessionId !== undefined;
      const headers = this.requestHeaders({
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(requestOptions?.modernHeaders ?? {}),
      });
      const res = await fetch(this.url, { method: "POST", headers, body, signal: controller.signal });

      if (!res.ok) {
        if (res.status === 404 && hadSession && !this.modern) {
          // MCP 2025-06-18 §Session Management: a 404 for a request carrying
          // Mcp-Session-Id means the session is gone; clear it so the client
          // can send a fresh InitializeRequest without a session ID.
          try {
            await res.body?.cancel();
          } catch {
            // Ignore body cleanup errors; the 404 still means session expiry.
          }
          this.sessionId = undefined;
          this.protocolVersion = undefined;
          this.resetNotificationStream();
          throw new McpHttpSessionExpiredError();
        }
        const text = await res.text().catch(() => "");
        throw httpFailureError(res.status, text);
      }

      const sid = res.headers.get("mcp-session-id");
      if (sid && !this.modern) this.sessionId = sid;

      const raw = await res.text();
      if (expectId === undefined) return undefined; // a notification has no response to correlate

      const contentType = res.headers.get("content-type") ?? "";
      const messages = contentType.includes("text/event-stream") ? parseSse(raw) : [parseJson(raw)];
      for (const message of messages) {
        this.handleIncomingMessage(message);
      }
      const match = messages.find((m): m is McpResponse => "id" in m && m.id === expectId);
      if (!match) throw new Error(`MCP HTTP response missing a result for id ${String(expectId)}`);
      return match;
    } catch (error) {
      if (callerAborted) {
        // On modern Streamable HTTP closing the response stream IS cancellation;
        // no notifications/cancelled is sent (spec Cancellation).
        if (expectId !== undefined && !this.modern) {
          this.sendCancelled(expectId, abortReasonText(signal?.reason));
        }
        throw mcpAbortError("HTTP", requestOptions?.method ?? "request");
      }
      if (timedOut) {
        if (expectId !== undefined && !this.modern) {
          this.sendCancelled(expectId, "request timed out");
        }
        throw new Error(`MCP HTTP request timed out after ${this.timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.activeControllers.delete(controller);
    }
  }

  /**
   * Open `subscriptions/listen` over a modern Streamable HTTP POST response
   * stream. The stream stays open without a per-request timeout; closing the
   * handle aborts the fetch (closing the SSE response stream cancels the
   * request per 2026-07-28). No `Last-Event-ID` resumption is used.
   */
  async openRequestStream(
    method: string,
    params?: unknown,
    onClose?: (error?: Error) => void,
  ): Promise<McpStreamHandle> {
    if (this.closed) throw new Error("MCP HTTP transport closed");
    const id: JsonRpcId = this.nextId++;
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    let res: Awaited<ReturnType<typeof fetch>>;
    // Bound only the header/first-response phase with timeoutMs; an open SSE
    // stream must then stay open without a per-request timeout. Without this,
    // a server that accepts the socket and never writes headers hangs forever.
    let headerTimerFired = false;
    const headerTimer = setTimeout(() => {
      headerTimerFired = true;
      controller.abort();
    }, this.timeoutMs);
    if (typeof headerTimer.unref === "function") headerTimer.unref();
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: this.requestHeaders({
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...modernHttpHeaders(method, params),
        }),
        body: JSON.stringify(req),
        signal: controller.signal,
      });
    } catch (err) {
      this.activeControllers.delete(controller);
      clearTimeout(headerTimer);
      if (headerTimerFired) {
        throw new Error(`MCP HTTP request timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    }

    if (!res.ok) {
      clearTimeout(headerTimer);
      const text = await res.text().catch(() => "");
      this.activeControllers.delete(controller);
      throw httpFailureError(res.status, text);
    }

    const contentType = res.headers.get("content-type") ?? "";
    let closedByCaller = false;
    let donePromise: Promise<void>;

    if (!contentType.toLowerCase().includes("text/event-stream")) {
      try {
        const raw = await res.text();
        clearTimeout(headerTimer);
        this.activeControllers.delete(controller);
        let parsed: McpResponse | undefined;
        try {
          parsed = JSON.parse(raw) as McpResponse;
        } catch {
          throw new Error(`MCP HTTP stream request "${method}" returned invalid JSON`);
        }
        if (parsed.error) {
          throw new McpRpcError(parsed.error.code, parsed.error.message, parsed.error.data);
        }
        // Immediate result (e.g. server declined an empty filter and ended cleanly).
        donePromise = Promise.resolve();
        const timer = setTimeout(() => {
          if (!closedByCaller) onClose?.();
        }, 0);
        timer.unref?.();
      } catch (err) {
        clearTimeout(headerTimer);
        this.activeControllers.delete(controller);
        controller.abort();
        if (headerTimerFired) throw new Error(`MCP HTTP request timed out after ${this.timeoutMs}ms`);
        throw err;
      }
    } else {
      clearTimeout(headerTimer);
      donePromise = this.pumpModernSse(res, controller, id, (graceful, error) => {
        if (closedByCaller) return;
        if (graceful) onClose?.();
        else onClose?.(error ?? new Error("MCP subscription stream closed unexpectedly"));
      }).catch((err: unknown) => {
        if (closedByCaller || controller.signal.aborted || this.closed) return;
        onClose?.(err instanceof Error ? err : new Error(String(err)));
      }).finally(() => {
        this.activeControllers.delete(controller);
      });
    }

    return {
      requestId: id,
      close: async () => {
        if (closedByCaller) return;
        closedByCaller = true;
        controller.abort();
        await donePromise.catch(() => {});
      },
    };
  }

  private async pumpModernSse(
    res: Awaited<ReturnType<typeof fetch>>,
    controller: AbortController,
    listenId: JsonRpcId,
    onEnd: (graceful: boolean, error?: Error) => void,
  ): Promise<void> {
    const reader = res.body?.getReader();
    if (!reader) throw new Error("MCP HTTP subscription stream had an empty body");
    const decoder = new TextDecoder();
    let lineBuffer = "";
    let dataLines: string[] = [];
    let endedByResponse = false;
    let endArgs: { graceful: boolean; error?: Error } | undefined;

    const dispatch = (): void => {
      const data = dataLines.join("\n").trim();
      dataLines = [];
      if (data === "") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data) as unknown;
      } catch {
        return;
      }
      const messages = Array.isArray(parsed) ? parsed : [parsed];
      for (const message of messages) {
        if (typeof message !== "object" || message === null) continue;
        const m = message as { id?: unknown; method?: unknown; error?: unknown };
        // The JSON-RPC response with the listen request's id is the server's
        // graceful end-of-subscription signal (not a notification).
        if (typeof m.method !== "string" && m.id !== undefined && m.id === listenId) {
          endedByResponse = true;
          if (m.error && typeof m.error === "object") {
            const e = m.error as { code?: unknown; message?: unknown; data?: unknown };
            endArgs = {
              graceful: false,
              error: new McpRpcError(
                typeof e.code === "number" ? e.code : undefined,
                typeof e.message === "string" ? e.message : "MCP subscription failed",
                e.data,
              ),
            };
          } else {
            endArgs = { graceful: true };
          }
          return;
        }
        this.handleIncomingMessage(message);
      }
    };

    const consumeLine = (line: string): void => {
      if (line === "") {
        dispatch();
        return;
      }
      if (line.startsWith(":")) return;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") dataLines.push(value);
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted || this.closed) return;
        if (done) break;
        if (!value) continue;
        lineBuffer += decoder.decode(value, { stream: true });
        let idx = lineBuffer.indexOf("\n");
        while (idx >= 0 && !endedByResponse) {
          let line = lineBuffer.slice(0, idx);
          lineBuffer = lineBuffer.slice(idx + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          consumeLine(line);
          idx = lineBuffer.indexOf("\n");
        }
        if (endedByResponse) break;
      }
      if (!endedByResponse) {
        const tail = lineBuffer + decoder.decode();
        if (tail.length > 0) consumeLine(tail.endsWith("\r") ? tail.slice(0, -1) : tail);
        if (dataLines.length > 0) dispatch();
      }
    } finally {
      if (endedByResponse) {
        controller.abort();
        await reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // Stream may already be cancelled.
      }
    }
    if (endArgs) onEnd(endArgs.graceful, endArgs.error);
    else onEnd(false);
  }

  private sendCancelled(requestId: JsonRpcId, reason: string): void {
    if (this.closed) return;
    const notification = {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId, reason },
    };
    void this.post(JSON.stringify(notification), undefined).catch(() => {
      // Best-effort cancellation must not mask the timeout error.
    });
  }
  /** Stop the current GET stream and allow a fresh one after re-initialization. */
  private resetNotificationStream(): void {
    this.notificationGeneration += 1;
    this.stopNotificationStream();
    this.notificationStarted = false;
    this.lastEventId = undefined;
  }

  private stopNotificationStream(): void {
    this.notificationController?.abort();
    this.notificationController = undefined;
    if (this.notificationRetryTimer !== undefined) {
      clearTimeout(this.notificationRetryTimer);
      this.notificationRetryTimer = undefined;
    }
    this.notificationRetryResolve?.();
    this.notificationRetryResolve = undefined;
  }

  private async runNotificationStream(generation: number): Promise<void> {
    let attempt = 0;
    while (
      generation === this.notificationGeneration &&
      !this.closed &&
      !this.notificationsUnsupported
    ) {
      const controller = new AbortController();
      this.notificationController = controller;
      let retry = false;
      try {
        const headers = this.requestHeaders({
          accept: "text/event-stream",
          ...(this.lastEventId !== undefined ? { "last-event-id": this.lastEventId } : {}),
        });
        const res = await fetch(this.url, { method: "GET", headers, signal: controller.signal });
        if (res.status === 405) {
          await res.body?.cancel().catch(() => {});
          this.notificationsUnsupported = true;
          this.notificationStarted = false;
          return;
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          this.notificationStarted = false;
          return;
        }
        const contentType = res.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("text/event-stream")) {
          await res.body?.cancel().catch(() => {});
          this.notificationsUnsupported = true;
          this.notificationStarted = false;
          return;
        }
        attempt = 0;
        await this.consumeNotificationStream(res, generation);
        retry = true;
      } catch {
        if (generation !== this.notificationGeneration || this.closed) return;
        retry = true;
      } finally {
        if (this.notificationController === controller) this.notificationController = undefined;
      }
      if (!retry || generation !== this.notificationGeneration || this.closed || this.notificationsUnsupported) {
        return;
      }
      const delay = Math.min(this.reconnectDelayMs * 2 ** Math.min(attempt, 4), 5_000);
      attempt += 1;
      await this.waitForNotificationRetry(delay);
      if (generation !== this.notificationGeneration || this.closed || this.notificationsUnsupported) return;
    }
  }

  private waitForNotificationRetry(delay: number): Promise<void> {
    return new Promise<void>((resolve) => {
      this.notificationRetryResolve = resolve;
      const timer = setTimeout(() => {
        this.notificationRetryTimer = undefined;
        this.notificationRetryResolve = undefined;
        resolve();
      }, delay);
      if (typeof timer.unref === "function") timer.unref();
      this.notificationRetryTimer = timer;
    });
  }

  private async consumeNotificationStream(
    res: Awaited<ReturnType<typeof fetch>>,
    generation: number,
  ): Promise<void> {
    const reader = res.body?.getReader();
    if (!reader) throw new Error("MCP HTTP notification stream had an empty body");
    const decoder = new TextDecoder();
    let lineBuffer = "";
    let eventId = "";
    let dataLines: string[] = [];

    const dispatch = (): void => {
      const data = dataLines.join("\n").trim();
      const id = eventId;
      eventId = "";
      dataLines = [];
      if (id !== "") this.lastEventId = id;
      if (data === "") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data) as unknown;
      } catch {
        return;
      }
      const messages = Array.isArray(parsed) ? parsed : [parsed];
      for (const message of messages) {
        this.handleIncomingMessage(message);
      }
    };

    const consumeLine = (line: string): void => {
      if (line === "") {
        dispatch();
        return;
      }
      if (line.startsWith(":")) return;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "id") eventId = value;
      else if (field === "data") dataLines.push(value);
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (generation !== this.notificationGeneration || this.closed) return;
        if (done) break;
        if (!value) continue;
        lineBuffer += decoder.decode(value, { stream: true });
        let idx = lineBuffer.indexOf("\n");
        while (idx >= 0) {
          let line = lineBuffer.slice(0, idx);
          lineBuffer = lineBuffer.slice(idx + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          consumeLine(line);
          idx = lineBuffer.indexOf("\n");
        }
      }
      const tail = lineBuffer + decoder.decode();
      if (tail.length > 0) consumeLine(tail.endsWith("\r") ? tail.slice(0, -1) : tail);
      dispatch();
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The stream may already be released after abort.
      }
    }
    if (generation === this.notificationGeneration && !this.closed) {
      throw new Error("MCP HTTP notification stream closed");
    }
  }

  private handleIncomingMessage(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const message = raw as { method?: unknown; id?: unknown; params?: unknown };
    if (typeof message.method !== "string") return;
    if (typeof message.id === "number" || typeof message.id === "string") {
      // Modern Streamable HTTP forbids independent server-initiated requests
      // on streams (they use MRTR inputRequests instead).
      if (this.modern) return;
      this.handleServerRequest({
        id: message.id,
        method: message.method,
        ...(message.params !== undefined ? { params: message.params } : {}),
      });
      return;
    }
    const notification = {
      jsonrpc: "2.0",
      method: message.method,
      ...(message.params !== undefined ? { params: message.params } : {}),
    } satisfies McpNotification;
    this.serverRequests.cancelFromNotification(notification);
    this.notificationHandler?.(notification);
  }

  private handleServerRequest(request: McpServerRequest): void {
    this.serverRequests.track(request, (response) => {
      if (this.closed) return;
      void this.post(JSON.stringify(response), undefined).catch(() => {
        // Best effort: a failed response POST must not break the SSE reader.
      });
    });
  }
}

function parseJson(raw: string): McpIncoming {
  const trimmed = raw.trim();
  if (trimmed === "") throw new Error("MCP HTTP response had an empty body");
  return JSON.parse(trimmed) as McpIncoming;
}

/**
 * Parse an SSE body into its JSON-RPC messages. Each `data:` line is one
 * message; an event's multiple `data:` lines are joined with a newline per the
 * SSE spec, though MCP sends one message per line in practice.
 */
function parseSse(raw: string): McpIncoming[] {
  const messages: McpIncoming[] = [];
  const normalized = raw.replace(/\r\n?/g, "\n");
  for (const event of normalized.split(/\n{2,}/)) {
    const dataLines: string[] = [];
    for (const line of event.split("\n")) {
      if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ ?/, ""));
    }
    if (dataLines.length === 0) continue;
    const data = dataLines.join("\n").trim();
    if (data === "") continue;
    try {
      messages.push(JSON.parse(data) as McpIncoming);
    } catch {
      // A malformed event is skipped; a missing id for a request still fails clearly.
    }
  }
  return messages;
}

function httpFailureError(status: number, text: string): McpRpcError {
  const fallbackMsg = `MCP HTTP request failed with status ${String(status)}: ${truncate(text)}`;
  try {
    const parsed = JSON.parse(text) as { error?: { code?: unknown; message?: unknown; data?: unknown } } | null;
    const e = parsed?.error;
    if (e && typeof e.code === "number" && typeof e.message === "string") {
      return new McpRpcError(e.code, fallbackMsg, e.data, status);
    }
  } catch {
    // Non-JSON HTTP error body: still carries status for modern/legacy fallback.
  }
  return new McpRpcError(undefined, fallbackMsg, undefined, status);
}

function truncate(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
