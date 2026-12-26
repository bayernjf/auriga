import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { JsonRpcId, McpIncoming, McpRequest } from "./types.js";

/**
 * Transport abstraction over which an McpClient speaks JSON-RPC. stdio is the
 * M1 transport; Streamable HTTP is implemented in http.ts. A transport's
 * `notify` may be fire-and-forget (stdio) or async (HTTP), so the client awaits
 * it either way.
 */
export interface McpTransport {
  start(): Promise<void>;
  request(method: string, params?: unknown): Promise<unknown>;
  notify(method: string, params?: unknown): void | Promise<void>;
  close(): Promise<void>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Stdio transport: spawn a server command and speak newline-delimited JSON-RPC
 * over its stdin/stdout. Responses are correlated to requests by id.
 */
export class StdioMcpTransport implements McpTransport {
  private command: string;
  private args: string[];
  private env: Record<string, string> | undefined;
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<JsonRpcId, Pending>();
  private buffer = "";

  constructor(command: string, args: string[] = [], env?: Record<string, string>) {
    this.command = command;
    this.args = args;
    this.env = env;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, this.args, {
        stdio: ["pipe", "pipe", "pipe"],
        // Credentials are merged over the process environment, never logged.
        ...(this.env ? { env: { ...process.env, ...this.env } } : {}),
      });
      this.child = child;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.onData(chunk));
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", () => {
        // MCP reserves stderr for diagnostics; ignore in M1.
      });
      child.once("error", (err) => reject(err));
      child.once("spawn", () => resolve());
    });
  }

  request(method: string, params?: unknown): Promise<unknown> {
    const child = this.child;
    if (!child) throw new Error("transport not started");
    const id: JsonRpcId = this.nextId++;
    const req: McpRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify(req)}\n`);
    });
  }

  notify(method: string, params?: unknown): void {
    const child = this.child;
    if (!child) throw new Error("transport not started");
    const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
    child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      const child = this.child;
      if (!child || child.exitCode !== null) {
        resolve();
        return;
      }
      child.once("close", () => resolve());
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 1000);
      timer.unref();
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
    if ("id" in msg && msg.id !== undefined && msg.id !== null) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message));
      } else {
        entry.resolve(msg.result);
      }
    }
    // Notifications are ignored in M1.
  }
}
