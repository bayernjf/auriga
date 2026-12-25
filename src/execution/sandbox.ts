import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { sandboxAvailable, sandboxUnavailableError, wrapShellCommand } from "../tools/sandbox.js";
import { LocalBackend } from "./local.js";
import type {
  BackendDirEntry,
  BackendStat,
  BackendWriteOptions,
  ExecRequest,
  ExecResult,
  ExecutionBackend,
  ExecutionBackendCapabilities,
} from "./types.js";

export interface SandboxBackendOptions {
  workspaceRoot: string;
  allowNetwork: boolean;
  /** Override the platform check in tests; defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** Home directory for the sandbox profile's `~/.auriga` writable path. */
  home?: string;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * macOS workspace sandbox backend (AU-91). Wraps LocalBackend with
 * sandbox-exec (SBPL): writes stay inside the workspace, network is denied
 * unless allowed, and the child environment is filtered so host credentials do
 * not leak into sandboxed commands. Unsupported platforms fail closed rather
 * than silently falling back to LocalBackend.
 */
export class SandboxBackend implements ExecutionBackend {
  readonly id = "sandbox";
  readonly capabilities: ExecutionBackendCapabilities;
  readonly workspaceRoot: string;
  private readonly local: LocalBackend;
  private readonly allowNetwork: boolean;
  private readonly home: string | undefined;

  constructor(options: SandboxBackendOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.allowNetwork = options.allowNetwork;
    this.home = options.home;
    this.local = new LocalBackend({ workspaceRoot: this.workspaceRoot, envPolicy: "filtered" });
    const platform = options.platform ?? process.platform;
    const available = sandboxAvailable(platform);
    const unavailableReason = sandboxUnavailableError(platform);
    this.capabilities = {
      kind: "sandbox",
      local: true,
      localFiles: true,
      sandboxed: true,
      available,
      ...(unavailableReason !== undefined ? { unavailableReason } : {}),
      exec: available,
      fileRead: true,
      fileWrite: true,
      directoryList: true,
      stat: true,
      cancel: true,
      cleanup: true,
      environment: "filtered",
      inheritsHostEnvironment: false,
      network: this.allowNetwork ? "allowed" : "denied",
      maxOutputChars: this.local.capabilities.maxOutputChars,
    };
  }

  private failed(id: string, error: string): ExecResult {
    return {
      id,
      backend: this.id,
      ok: false,
      stdout: "",
      stderr: "",
      output: "",
      truncated: false,
      exitCode: null,
      timedOut: false,
      aborted: false,
      cancelled: false,
      error,
      durationMs: 0,
    };
  }

  async exec(request: ExecRequest): Promise<ExecResult> {
    const id = request.id ?? randomUUID();
    if (!this.capabilities.exec) {
      return this.failed(id, this.capabilities.unavailableReason ?? "sandbox backend is unavailable");
    }
    let cwd: string;
    try {
      cwd = this.local.resolveWorkspacePath(request.cwd ?? ".");
    } catch (err) {
      return this.failed(id, err instanceof Error ? err.message : String(err));
    }

    const wrapped =
      request.args !== undefined
        ? wrapShellCommand([request.command, ...request.args].map(shellQuote).join(" "), {
            cwd,
            allowNetwork: this.allowNetwork,
            ...(this.home !== undefined ? { home: this.home } : {}),
          })
        : wrapShellCommand(request.command, {
            cwd,
            allowNetwork: this.allowNetwork,
            ...(this.home !== undefined ? { home: this.home } : {}),
          });

    const forwarded: ExecRequest = {
      command: wrapped.file,
      args: wrapped.args,
      cwd,
      id,
      ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      ...(request.maxOutputChars !== undefined ? { maxOutputChars: request.maxOutputChars } : {}),
      ...(request.env !== undefined ? { env: request.env } : {}),
      ...(request.label !== undefined ? { label: request.label } : {}),
    };
    const result = await this.local.exec(forwarded);
    return { ...result, backend: this.id };
  }

  async cancel(execId?: string): Promise<number> {
    return this.local.cancel(execId);
  }

  async cleanup(): Promise<void> {
    await this.local.cleanup();
  }

  async stat(path: string): Promise<BackendStat> {
    return this.local.stat(path);
  }

  read(path: string, options?: { encoding?: "utf8"; maxBytes?: number }): Promise<string>;
  read(path: string, options: { encoding: "buffer"; maxBytes?: number }): Promise<Buffer>;
  read(path: string, options: { encoding?: "utf8" | "buffer"; maxBytes?: number } = {}): Promise<string | Buffer> {
    if (options.encoding === "buffer") {
      return this.local.read(path, {
        encoding: "buffer",
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      });
    }
    return this.local.read(path, {
      ...(options.encoding !== undefined ? { encoding: options.encoding } : {}),
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    });
  }

  async write(path: string, data: string | Buffer, options?: BackendWriteOptions): Promise<void> {
    return this.local.write(path, data, options);
  }

  async readDir(path: string): Promise<BackendDirEntry[]> {
    return this.local.readDir(path);
  }
}
