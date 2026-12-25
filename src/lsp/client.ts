import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { LspServerSpec } from "./config.js";
import { DEFAULT_LSP_TIMEOUT_MS } from "./config.js";

/**
 * Minimal LSP client over stdio (design 18 §6 AU-86):
 * initialize → initialized → didOpen/didChange → publishDiagnostics → shutdown → exit.
 *
 * The transport uses the LSP base protocol (`Content-Length: N\r\n\r\n<body>`),
 * counted in UTF-8 bytes, not JavaScript string length. Server→client requests
 * are answered with null (or a null array for workspace/configuration) so a
 * server such as typescript-language-server does not hang waiting on us.
 */

export interface LspRange {
  start?: { line?: number; character?: number };
  end?: { line?: number; character?: number };
}

export interface LspRawDiagnostic {
  range?: LspRange;
  severity?: number;
  source?: string;
  message?: string;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface DiagnosticsWaiter {
  uri: string;
  afterSeq: number;
  resolve: (value: { diagnostics: LspRawDiagnostic[]; timedOut: boolean }) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
  cleanup: () => void;
}

export interface LspClientOptions {
  spec: LspServerSpec;
  cwd: string;
  requestTimeoutMs?: number;
}

function canonicalDir(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Prefer a local `node_modules/.bin` tool when present, otherwise rely on PATH. */
function resolveServerCommand(command: string, cwd: string): string {
  if (command.includes("/") || command.includes("\\")) return command;
  const local = join(cwd, "node_modules", ".bin", command);
  return existsSync(local) ? local : command;
}

export class LspClient {
  private spec: LspServerSpec;
  private cwd: string;
  private requestTimeoutMs: number;
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private waiters: DiagnosticsWaiter[] = [];
  private buffer = Buffer.alloc(0);
  private diagnostics = new Map<string, { seq: number; items: LspRawDiagnostic[] }>();
  private versions = new Map<string, number>();
  private open = new Set<string>();
  private exited = false;
  private closed = false;
  private exitError = "";
  private stderrTail = "";

  constructor(options: LspClientOptions) {
    this.spec = options.spec;
    this.cwd = options.cwd;
    this.requestTimeoutMs = options.requestTimeoutMs ?? options.spec.timeoutMs ?? DEFAULT_LSP_TIMEOUT_MS;
  }

  isAlive(): boolean {
    return this.child !== undefined && !this.exited && !this.closed;
  }

  async initialize(): Promise<void> {
    const command = resolveServerCommand(this.spec.command, this.cwd);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(command, this.spec.args, {
        cwd: this.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env },
      });
    } catch (err) {
      throw new Error(`cannot start language server "${this.spec.name}": ${err instanceof Error ? err.message : String(err)}`);
    }
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    child.stdin.on("error", () => undefined);
    child.once("error", (err) => {
      this.fail(`language server "${this.spec.name}" failed: ${err.message}`);
    });
    child.once("exit", (code, signal) => {
      this.fail(`language server "${this.spec.name}" exited (${signal ?? `code ${code}`})`);
    });

    const root = canonicalDir(this.cwd);
    const rootUri = pathToFileURL(root).href;
    const params = {
      processId: process.pid,
      rootUri,
      rootPath: root,
      workspaceFolders: [{ uri: rootUri, name: basename(root) }],
      capabilities: {
        textDocument: {
          synchronization: { dynamicRegistration: false, willSave: false, willSaveWaitUntil: false, didSave: false },
          publishDiagnostics: { relatedInformation: true },
        },
        workspace: { workspaceFolders: true, configuration: true },
      },
      ...(this.spec.initializationOptions !== undefined
        ? { initializationOptions: this.spec.initializationOptions }
        : {}),
    };
    try {
      await this.request("initialize", params, this.requestTimeoutMs);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const stderr = this.stderrTail.trim();
      throw new Error(`${message}${stderr ? ` | stderr: ${stderr.slice(-300)}` : ""}`);
    }
    this.notify("initialized", {});
  }

  /** Sequence number of the latest publishDiagnostics for a document (0 if none). */
  diagnosticSeq(uri: string): number {
    return this.diagnostics.get(uri)?.seq ?? 0;
  }

  /** Send didOpen the first time, didChange afterwards (full-text sync). */
  updateDocument(uri: string, languageId: string, text: string): void {
    if (!this.open.has(uri)) {
      this.open.add(uri);
      this.versions.set(uri, 1);
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });
      return;
    }
    const version = (this.versions.get(uri) ?? 1) + 1;
    this.versions.set(uri, version);
    this.notify("textDocument/didChange", {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
  }

  /** Wait for the next publishDiagnostics after `afterSeq`; resolves with timedOut instead of throwing. */
  waitForDiagnostics(
    uri: string,
    afterSeq: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ diagnostics: LspRawDiagnostic[]; timedOut: boolean }> {
    const latest = this.diagnostics.get(uri);
    if (latest && latest.seq > afterSeq) {
      return Promise.resolve({ diagnostics: latest.items, timedOut: false });
    }
    if (this.exited) return Promise.reject(new Error(this.exitError || "language server exited"));
    if (signal?.aborted) return Promise.reject(new Error("aborted"));

    return new Promise((resolve, reject) => {
      const waiter: DiagnosticsWaiter = {
        uri,
        afterSeq,
        resolve,
        reject,
        timer: setTimeout(() => undefined, 0),
        cleanup: () => undefined,
      };
      const cleanup = (): void => {
        clearTimeout(waiter.timer);
        if (waiter.signal && waiter.onAbort) waiter.signal.removeEventListener("abort", waiter.onAbort);
      };
      waiter.cleanup = cleanup;
      waiter.timer = setTimeout(() => {
        cleanup();
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        const current = this.diagnostics.get(uri);
        resolve({ diagnostics: current?.items ?? [], timedOut: true });
      }, timeoutMs);
      waiter.timer.unref?.();
      if (signal) {
        waiter.signal = signal;
        waiter.onAbort = () => {
          cleanup();
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new Error("aborted"));
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.waiters.push(waiter);
    });
  }

  /** Best-effort LSP shutdown; always bounded and always kills a server that will not leave. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    if (!child) return;
    if (!this.exited) {
      try {
        await this.request("shutdown", null, 500);
      } catch {
        // server may already be gone or unresponsive; the kill below is the backstop
      }
      if (!this.exited) {
        try {
          this.notify("exit", undefined);
        } catch {
          // ignore; we are closing anyway
        }
        await this.waitForExit(300);
      }
      if (!this.exited) {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        await this.waitForExit(200);
      }
      if (!this.exited) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        await this.waitForExit(300);
      }
    }
    this.fail("closed");
  }

  private waitForExit(ms: number): Promise<void> {
    if (this.exited || !this.child) return Promise.resolve();
    const child = this.child;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.child || this.exited) {
      return Promise.reject(new Error(this.exitError || "language server not running"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
  }

  private write(message: unknown): void {
    const child = this.child;
    if (!child || this.exited) throw new Error(this.exitError || "language server not running");
    const body = JSON.stringify(message);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const total = headerEnd + 4 + length;
      if (this.buffer.length < total) return;
      const body = this.buffer.subarray(headerEnd + 4, total).toString("utf8");
      this.buffer = this.buffer.subarray(total);
      let message: unknown;
      try {
        message = JSON.parse(body);
      } catch {
        continue;
      }
      this.onMessage(message);
    }
  }

  private onMessage(raw: unknown): void {
    if (typeof raw !== "object" || raw === null) return;
    const msg = raw as {
      id?: number | string | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code?: number; message?: string };
    };
    // Response to one of our requests.
    if (msg.id !== undefined && msg.id !== null && msg.method === undefined) {
      const id = typeof msg.id === "number" ? msg.id : Number(msg.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      if (msg.error) pending.reject(new Error(msg.error.message ?? "LSP request failed"));
      else pending.resolve(msg.result);
      return;
    }
    // Server→client request: answer so the server never waits on us.
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null) {
      let result: unknown = null;
      if (msg.method === "workspace/configuration") {
        const items = (msg.params as { items?: unknown } | undefined)?.items;
        result = Array.isArray(items) ? items.map(() => null) : [];
      }
      try {
        this.write({ jsonrpc: "2.0", id: msg.id, result });
      } catch {
        // server went away while answering; its exit handler cleans up
      }
      return;
    }
    if (msg.method === "textDocument/publishDiagnostics") {
      const params = msg.params as { uri?: unknown; diagnostics?: unknown } | undefined;
      if (typeof params?.uri === "string" && Array.isArray(params.diagnostics)) {
        const previous = this.diagnostics.get(params.uri)?.seq ?? 0;
        const state = { seq: previous + 1, items: params.diagnostics as LspRawDiagnostic[] };
        this.diagnostics.set(params.uri, state);
        this.releaseWaiters(params.uri, state);
      }
    }
  }

  private releaseWaiters(uri: string, state: { seq: number; items: LspRawDiagnostic[] }): void {
    const remaining: DiagnosticsWaiter[] = [];
    for (const waiter of this.waiters) {
      if (waiter.uri === uri && state.seq > waiter.afterSeq) {
        waiter.cleanup();
        waiter.resolve({ diagnostics: state.items, timedOut: false });
      } else {
        remaining.push(waiter);
      }
    }
    this.waiters = remaining;
  }

  private fail(reason: string): void {
    if (this.exited) return;
    this.exited = true;
    this.exitError = reason;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
    for (const waiter of this.waiters.splice(0)) {
      waiter.cleanup();
      waiter.reject(new Error(reason));
    }
  }
}