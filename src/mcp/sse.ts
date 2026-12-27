import type { JsonRpcId, McpRequest, McpResponse } from "./types.js";
import type { McpTransport } from "./stdio.js";

/**
 * Legacy MCP SSE transport (2024-11-05): a long-lived GET opens an SSE stream;
 * the first `endpoint` event tells the client where to POST JSON-RPC messages,
 * and responses arrive as `message` events on that same GET stream.
 *
 * Like the Streamable HTTP transport, the URL is trusted user configuration
 * and is not routed through the SSRF guard for model-supplied fetches.
 */

const DEFAULT_TIMEOUT_MS = 30_000;

export interface SseMcpOptions {
  timeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class SseMcpTransport implements McpTransport {
  private readonly url: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private endpoint?: string;
  private startPromise?: Promise<void>;
  private closed = false;
  private failure?: Error;
  private streamController: AbortController | undefined;
  private startResolve: (() => void) | undefined;
  private startReject: ((err: Error) => void) | undefined;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, Pending>();
  private readonly postControllers = new Set<AbortController>();
  private lineBuffer = "";
  private eventName = "";
  private dataLines: string[] = [];

  constructor(url: string, headers: Record<string, string> = {}, options: SseMcpOptions = {}) {
    this.url = url;
    this.headers = headers;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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

  async request(method: string, params?: unknown): Promise<unknown> {
    this.assertReady();
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        reject(new Error(`MCP SSE request "${method}" timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      void this.post(JSON.stringify(req)).catch((err: unknown) => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.assertReady();
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    await this.post(JSON.stringify(msg));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectOutstanding(new Error("MCP SSE transport closed"));
  }

  private assertReady(): void {
    if (this.closed) throw new Error("MCP SSE transport closed");
    if (this.failure) throw this.failure;
    if (this.endpoint === undefined) throw new Error("MCP SSE endpoint is not available");
  }

  private async openStream(controller: AbortController): Promise<void> {
    try {
      const headers: Record<string, string> = {
        accept: "text/event-stream",
        ...this.headers,
      };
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
      this.fail(err instanceof Error ? err : new Error(String(err)));
    }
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
    else if (field === "data") this.dataLines.push(value);
  }

  private dispatchEvent(): void {
    const name = this.eventName || "message";
    const data = this.dataLines.join("\n").trim();
    this.eventName = "";
    this.dataLines = [];
    if (data === "") return;
    if (name === "endpoint") {
      this.onEndpoint(data);
      return;
    }
    if (name === "message") this.onMessage(data);
  }

  private onEndpoint(data: string): void {
    if (this.closed || this.failure !== undefined || this.endpoint !== undefined) return;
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
    const resolve = this.startResolve;
    this.clearStart();
    resolve?.();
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
        throw new Error(`MCP SSE message POST timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      this.postControllers.delete(controller);
    }
  }

  private clearStart(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = undefined;
    this.startResolve = undefined;
    this.startReject = undefined;
  }

  private rejectOutstanding(err: Error): void {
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

function truncate(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}