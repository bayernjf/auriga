import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type {
  JsonRpcId,
  McpIncoming,
  McpNotification,
  McpNotificationHandler,
  McpRequest,
  McpResponse,
  McpServerRequest,
  McpServerRequestHandler,
} from "./types.js";
import { abortReasonText, mcpAbortError } from "./cancel.js";
import { McpServerRequestTracker } from "./server-requests.js";
import { McpRpcError } from "./modern.js";
import type { McpRequestOptions } from "./types.js";

/** Handle to a long-lived request stream such as `subscriptions/listen`. */
export interface McpStreamHandle {
  readonly requestId: JsonRpcId;
  close(): Promise<void>;
}

/**
 * Transport abstraction over which an McpClient speaks JSON-RPC. stdio is the
 * M1 transport; Streamable HTTP is implemented in http.ts. A transport's
 * `notify` may be fire-and-forget (stdio) or async (HTTP), so the client awaits
 * it either way.
 */
export interface McpTransport {
  start(): Promise<void>;
  request(method: string, params?: unknown, options?: McpRequestOptions): Promise<unknown>;
  notify(method: string, params?: unknown): void | Promise<void>;
  close(): Promise<void>;
  /** Protocol revision this transport should offer in `initialize` (defaults to latest). */
  readonly defaultProtocolVersion?: string;
  /** HTTP transports remember the negotiated revision for subsequent headers. */
  setProtocolVersion?(version: string): void;
  /** Receive server-initiated notifications (messages without an id). */
  setNotificationHandler?(handler: McpNotificationHandler): void;
  /** Open a server-to-client stream when the transport supports one (Streamable HTTP GET SSE). */
  openNotificationStream?(): void;
  /** Handle server-initiated JSON-RPC requests (messages with both id and method). */
  setRequestHandler?(handler: McpServerRequestHandler): void;
  /** Set when the transport can carry stateless 2026-07-28 requests; value drives probe fallback rules. */
  readonly modernProbeStyle?: "stdio" | "http";
  /** Switch Streamable HTTP between session-era and stateless wire rules. */
  setModernMode?(modern: boolean): void;
  /** Open a long-lived notification stream (modern `subscriptions/listen`). */
  openRequestStream?(method: string, params?: unknown, onClose?: (error?: Error) => void): Promise<McpStreamHandle>;
}

/** Default per-request timeout, kept in line with the HTTP and SSE transports. */
export const DEFAULT_STDIO_TIMEOUT_MS = 30_000;

export interface StdioMcpOptions {
  /** Per-request timeout in milliseconds; defaults to 30 seconds. */
  timeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Present for `openRequestStream` requests, which end on a response or cancel. */
  onStreamClose: ((error?: Error) => void) | undefined;
}

/**
 * Stdio transport: spawn a server command and speak newline-delimited JSON-RPC
 * over its stdin/stdout. Responses are correlated to requests by id.
 *
 * Every pending request is bounded by `timeoutMs` and is rejected when the
 * child exits, fails, or the transport is closed; otherwise a hung server or
 * one that dies mid-call would leave the agent loop waiting forever.
 */
export class StdioMcpTransport implements McpTransport {
  readonly modernProbeStyle = "stdio" as const;
  private command: string;
  private args: string[];
  private env: Record<string, string> | undefined;
  private timeoutMs: number;
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<JsonRpcId, Pending>();
  private buffer = "";
  private closed = false;
  private exited = false;
  private failure?: Error;
  private closePromise?: Promise<void>;
  private notificationHandler?: McpNotificationHandler;
  private requestHandler?: McpServerRequestHandler;
  private readonly serverRequests = new McpServerRequestTracker(() => this.requestHandler);

  constructor(
    command: string,
    args: string[] = [],
    env?: Record<string, string>,
    options: StdioMcpOptions = {},
  ) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_STDIO_TIMEOUT_MS;
  }

  setNotificationHandler(handler: McpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  setRequestHandler(handler: McpServerRequestHandler): void {
    this.requestHandler = handler;
  }

  start(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("MCP stdio transport closed"));
    if (this.child) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, this.args, {
        stdio: ["pipe", "pipe", "pipe"],
        // Credentials are merged over the process environment, never logged.
        ...(this.env ? { env: { ...process.env, ...this.env } } : {}),
      });
      this.child = child;
      let spawned = false;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.onData(chunk));
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", () => {
        // MCP reserves stderr for diagnostics; ignore in M1.
      });
      child.stdin.on("error", (err: Error) => {
        // EPIPE after the server dies must not become an unhandled error event.
        const failure = this.failure ?? new Error(`MCP stdio transport write failed: ${err.message}`);
        this.failure ??= failure;
        this.failPending(failure);
      });
      child.once("error", (err: Error) => {
        this.exited = true;
        const failure = new Error(`MCP stdio server error: ${err.message}`);
        this.failure ??= failure;
        this.failPending(failure);
        if (!spawned) reject(err);
      });
      child.once("spawn", () => {
        spawned = true;
        resolve();
      });
      child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
        this.exited = true;
        const how = signal !== null ? `signal ${signal}` : `code ${String(code)}`;
        const failure = new Error(`MCP stdio server exited (${how})`);
        this.failure ??= failure;
        this.failPending(this.failure);
      });
    });
  }

  request(method: string, params?: unknown, options?: McpRequestOptions): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("MCP stdio transport closed"));
    if (this.failure) return Promise.reject(this.failure);
    const child = this.child;
    if (!child) throw new Error("transport not started");
    const signal = options?.signal;
    if (signal?.aborted) return Promise.reject(mcpAbortError("stdio", method));
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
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
        this.sendCancelled(id, abortReasonText(signal?.reason));
        reject(mcpAbortError("stdio", method));
      };
      timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        this.sendCancelled(id, "request timed out");
        entry.reject(new Error(`MCP stdio request "${method}" timed out after ${this.timeoutMs}ms`));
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
        onStreamClose: undefined,
      });
      if (signal?.aborted) {
        this.pending.delete(id);
        cleanup();
        reject(mcpAbortError("stdio", method));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        child.stdin.write(`${JSON.stringify(req)}\n`, (err?: Error | null) => {
          if (err) this.rejectPending(id, new Error(`MCP stdio transport write failed: ${err.message}`));
        });
      } catch (err) {
        this.rejectPending(id, err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private sendCancelled(requestId: JsonRpcId, reason: string): void {
    if (this.closed || this.failure !== undefined) return;
    const child = this.child;
    if (!child) return;
    const notification = {
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId, reason },
    };
    try {
      child.stdin.write(`${JSON.stringify(notification)}\n`, () => {});
    } catch {
      // Best-effort cancellation must not mask the timeout error.
    }
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) throw new Error("MCP stdio transport closed");
    if (this.failure) throw this.failure;
    const child = this.child;
    if (!child) throw new Error("transport not started");
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    try {
      child.stdin.write(`${JSON.stringify(msg)}\n`, (err?: Error | null) => {
        if (!err) return;
        const failure = this.failure ?? new Error(`MCP stdio transport write failed: ${err.message}`);
        this.failure ??= failure;
        this.failPending(failure);
      });
    } catch (err) {
      const failure = err instanceof Error ? err : new Error(String(err));
      this.failure ??= failure;
      this.failPending(failure);
    }
  }

  private handleServerRequest(request: McpServerRequest): void {
    this.serverRequests.track(request, (response) => this.sendServerResponse(response));
  }

  private sendServerResponse(response: McpResponse): void {
    if (this.closed || this.failure !== undefined) return;
    const child = this.child;
    if (!child) return;
    try {
      child.stdin.write(`${JSON.stringify(response)}\n`, (err?: Error | null) => {
        if (!err) return;
        const failure = this.failure ?? new Error(`MCP stdio transport write failed: ${err.message}`);
        this.failure ??= failure;
        this.failPending(failure);
      });
    } catch (err) {
      const failure = err instanceof Error ? err : new Error(String(err));
      this.failure ??= failure;
      this.failPending(failure);
    }
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.failPending(new Error("MCP stdio transport closed"));
    const child = this.child;
    if (!child || this.exited) {
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closePromise = new Promise<void>((resolve) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        child.kill();
        finish();
      }, 1000);
      timer.unref?.();
      child.once("close", finish);
      try {
        child.stdin.end();
      } catch {
        try {
          child.kill();
        } catch {
          // already gone
        }
        finish();
      }
    });
    return this.closePromise;
  }

  private rejectPending(id: JsonRpcId, err: Error): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.onStreamClose) {
      entry.onStreamClose(err);
      return;
    }
    entry.reject(err);
  }

  private failPending(err: Error): void {
    this.serverRequests.abortAll(err.message);
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.reject(err);
      entry.onStreamClose?.(err);
    }
  }

  /**
   * Open a stateless `subscriptions/listen` stream over stdio: all messages
   * share the single process channel, notifications flow to the notification
   * handler, and the request has no ordinary per-request timeout because the
   * stream stays open until cancelled or gracefully closed by the server.
   */
  openRequestStream(
    method: string,
    params?: unknown,
    onClose?: (error?: Error) => void,
  ): Promise<McpStreamHandle> {
    if (this.closed) return Promise.reject(new Error("MCP stdio transport closed"));
    if (this.failure) return Promise.reject(this.failure);
    const child = this.child;
    if (!child) return Promise.reject(new Error("transport not started"));
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    return new Promise((resolve, reject) => {
      const entry: Pending = {
        resolve: () => {},
        reject: () => {},
        timer: undefined,
        onStreamClose: onClose,
      };
      this.pending.set(id, entry);
      let handleClosed = false;
      try {
        child.stdin.write(`${JSON.stringify(req)}\n`, (err?: Error | null) => {
          if (err) this.rejectPending(id, new Error(`MCP stdio transport write failed: ${err.message}`));
        });
      } catch (err) {
        this.rejectPending(id, err instanceof Error ? err : new Error(String(err)));
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      resolve({
        requestId: id,
        close: async () => {
          if (handleClosed) return;
          handleClosed = true;
          if (!this.pending.delete(id)) return;
          // On stdio, cancelling a subscription sends notifications/cancelled
          // referencing the subscriptions/listen request id (spec Cancellation).
          this.sendCancelled(id, "subscription closed");
        },
      });
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx = this.buffer.indexOf("\n");
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.onLine(line);
      idx = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let msg: McpIncoming;
    try {
      msg = JSON.parse(line) as McpIncoming;
    } catch {
      return;
    }
    const maybeRequest = msg as {
      id?: unknown;
      method?: unknown;
      params?: unknown;
    };
    if (typeof maybeRequest.method === "string") {
      if (typeof maybeRequest.id === "number" || typeof maybeRequest.id === "string") {
        this.handleServerRequest({
          id: maybeRequest.id,
          method: maybeRequest.method,
          ...(maybeRequest.params !== undefined ? { params: maybeRequest.params } : {}),
        });
      } else {
        const notification = msg as McpNotification;
        this.serverRequests.cancelFromNotification(notification);
        this.notificationHandler?.(notification);
      }
      return;
    }
    if ("id" in msg && msg.id !== undefined && msg.id !== null) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.onStreamClose) {
        // A response on a subscriptions/listen request is its terminal
        // graceful closure (or a JSON-RPC error ending the stream).
        entry.onStreamClose(
          msg.error
            ? new McpRpcError(msg.error.code, msg.error.message, msg.error.data)
            : undefined,
        );
      } else if (msg.error) {
        entry.reject(new McpRpcError(msg.error.code, msg.error.message, msg.error.data));
      } else {
        entry.resolve(msg.result);
      }
    }
  }
}
