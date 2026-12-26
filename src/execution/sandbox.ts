import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  /** When network is denied, still allow localhost bind/inbound/outbound (local test servers). */
  allowLoopbackNetwork?: boolean;
  /** Deny host reads except workspace, runtime/system dirs and readableDirs; uses a synthetic HOME for child commands. */
  isolateReads?: boolean;
  /** Override the platform check in tests; defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** Home directory for the sandbox profile's `~/.auriga` writable path. */
  home?: string;
  /** Override the bubblewrap binary path (Linux); defaults to PATH lookup. */
  bwrapPath?: string;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export interface SandboxHomeRemoveOptions {
  recursive: true;
  force: true;
  maxRetries: number;
  retryDelay: number;
}

export type SandboxHomeRemover = (path: string, options: SandboxHomeRemoveOptions) => void;

/**
 * Remove the synthetic HOME created for a read-isolated shell. A lingering
 * child writer (for example Node's compile cache flushing into TMPDIR) can
 * race the recursive delete and surface ENOTEMPTY; cleanup is best effort and
 * must never mask the tool result or crash the CLI session.
 */
export function cleanupSandboxHome(
  dir: string,
  remover: SandboxHomeRemover = (path, options) => rmSync(path, options),
): void {
  try {
    remover(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Temporary directory cleanup is not part of the command's result.
  }
}

/**
 * Workspace sandbox backend (AU-91, AU-107). Wraps LocalBackend with
 * sandbox-exec (SBPL) on macOS or bubblewrap (bwrap) on Linux: writes stay
 * inside the workspace, network is denied unless allowed, and the child
 * environment is filtered so host credentials do not leak into sandboxed
 * commands. Unsupported platforms fail closed rather than silently falling
 * back to LocalBackend.
 */
export class SandboxBackend implements ExecutionBackend {
  readonly id = "sandbox";
  readonly capabilities: ExecutionBackendCapabilities;
  readonly workspaceRoot: string;
  private readonly local: LocalBackend;
  private readonly allowNetwork: boolean;
  private readonly allowLoopbackNetwork: boolean;
  readonly isolateReads: boolean;
  private readonly home: string | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly bwrapPath: string | undefined;

  constructor(options: SandboxBackendOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.allowNetwork = options.allowNetwork;
    this.allowLoopbackNetwork = options.allowLoopbackNetwork === true;
    this.isolateReads = options.isolateReads === true;
    this.home = options.home;
    this.platform = options.platform ?? process.platform;
    this.bwrapPath = options.bwrapPath;
    this.local = new LocalBackend({ workspaceRoot: this.workspaceRoot, envPolicy: "filtered" });
    const available = sandboxAvailable(this.platform, this.bwrapPath);
    const unavailableReason = sandboxUnavailableError(this.platform, this.bwrapPath);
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

    const sandboxHome = this.isolateReads ? mkdtempSync(join(tmpdir(), "auriga-sandbox-home-")) : undefined;
    const wrapOptions = {
      cwd,
      allowNetwork: this.allowNetwork,
      ...(this.allowLoopbackNetwork ? { allowLoopbackNetwork: true } : {}),
      platform: this.platform,
      ...(this.bwrapPath !== undefined ? { bwrapPath: this.bwrapPath } : {}),
      ...(this.home !== undefined ? { home: this.home } : {}),
      ...(this.isolateReads ? { isolateReads: true } : {}),
      ...(sandboxHome !== undefined ? { sandboxHome } : {}),
    };
    const wrapped =
      request.args !== undefined
        ? wrapShellCommand([request.command, ...request.args].map(shellQuote).join(" "), wrapOptions)
        : wrapShellCommand(request.command, wrapOptions);

    // A read-isolated shell must not inherit host-home pointers through env.
    // On Linux non-isolated sandbox runs, /tmp is a private tmpfs, so redirect
    // any inherited TMPDIR to it instead of a host path that is not mounted.
    const envOverlay: Record<string, string | undefined> | undefined =
      sandboxHome !== undefined
        ? {
            ...(request.env ?? {}),
            HOME: sandboxHome,
            TMPDIR: sandboxHome,
            TMP: sandboxHome,
            TEMP: sandboxHome,
            XDG_CONFIG_HOME: undefined,
            XDG_CACHE_HOME: undefined,
            XDG_DATA_HOME: undefined,
            npm_config_cache: undefined,
            NPM_CONFIG_CACHE: undefined,
            npm_config_userconfig: undefined,
            NPM_CONFIG_USERCONFIG: undefined,
            npm_config_prefix: undefined,
            NPM_CONFIG_PREFIX: undefined,
            GIT_CONFIG_GLOBAL: undefined,
          }
        : this.platform === "linux"
          ? { ...(request.env ?? {}), TMPDIR: "/tmp", TMP: "/tmp", TEMP: "/tmp" }
          : request.env;
    const forwarded: ExecRequest = {
      command: wrapped.file,
      args: wrapped.args,
      cwd,
      id,
      ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      ...(request.maxOutputChars !== undefined ? { maxOutputChars: request.maxOutputChars } : {}),
      ...(envOverlay !== undefined ? { env: envOverlay } : {}),
      ...(request.label !== undefined ? { label: request.label } : {}),
    };
    try {
      const result = await this.local.exec(forwarded);
      return { ...result, backend: this.id };
    } finally {
      if (sandboxHome !== undefined) cleanupSandboxHome(sandboxHome);
    }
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
