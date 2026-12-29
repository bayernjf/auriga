import type { JsonRpcId, McpIncoming, McpNotification, McpNotificationHandler, McpRequest, McpResponse } from "./types.js";
import type { McpTransport } from "./stdio.js";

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
}

export class StreamableHttpMcpTransport implements McpTransport {
  private url: string;
  private headers: Record<string, string>;
  private timeoutMs: number;
  private protocolVersion: string | undefined;
  private sessionId: string | undefined;
  private nextId = 1;
  private readonly activeControllers = new Set<AbortController>();
  private notificationHandler?: McpNotificationHandler;

  constructor(url: string, headers: Record<string, string> = {}, options: StreamableHttpOptions = {}) {
    this.url = url;
    this.headers = headers;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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

  setNotificationHandler(handler: McpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    const message = await this.post(JSON.stringify(req), id);
    if (!message) throw new Error(`MCP HTTP request "${method}" got no response`);
    if (message.error) throw new Error(message.error.message);
    return message.result;
  }

  notify(method: string, params?: unknown): Promise<void> {
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    return this.post(JSON.stringify(msg), undefined).then(() => undefined);
  }

  async close(): Promise<void> {
    for (const controller of this.activeControllers) controller.abort();
    this.activeControllers.clear();
    if (this.sessionId === undefined) return;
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
      ...(this.sessionId !== undefined ? { "mcp-session-id": this.sessionId } : {}),
      ...this.headers,
      ...(this.protocolVersion !== undefined && this.protocolVersion >= "2025-06-18"
        ? { "mcp-protocol-version": this.protocolVersion }
        : {}),
    };
  }

  /** POST one JSON-RPC message; `expectId` correlating to a response is optional for notifications. */
  private async post(body: string, expectId: JsonRpcId | undefined): Promise<McpResponse | undefined> {
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      const hadSession = this.sessionId !== undefined;
      const headers = this.requestHeaders({
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      });
      const res = await fetch(this.url, { method: "POST", headers, body, signal: controller.signal });

      if (!res.ok) {
        if (res.status === 404 && hadSession) {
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
          throw new McpHttpSessionExpiredError();
        }
        const text = await res.text().catch(() => "");
        throw new Error(`MCP HTTP request failed with status ${String(res.status)}: ${truncate(text)}`);
      }

      const sid = res.headers.get("mcp-session-id");
      if (sid) this.sessionId = sid;

      const raw = await res.text();
      if (expectId === undefined) return undefined; // a notification has no response to correlate

      const contentType = res.headers.get("content-type") ?? "";
      const messages = contentType.includes("text/event-stream") ? parseSse(raw) : [parseJson(raw)];
      for (const message of messages) {
        const candidate = message as { method?: unknown; id?: unknown; params?: unknown };
        if (
          typeof candidate.method === "string" &&
          (candidate.id === undefined || candidate.id === null)
        ) {
          this.notificationHandler?.({
            jsonrpc: "2.0",
            method: candidate.method,
            ...(candidate.params !== undefined ? { params: candidate.params } : {}),
          } satisfies McpNotification);
        }
      }
      const match = messages.find((m): m is McpResponse => "id" in m && m.id === expectId);
      if (!match) throw new Error(`MCP HTTP response missing a result for id ${String(expectId)}`);
      return match;
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(controller);
    }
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

function truncate(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
