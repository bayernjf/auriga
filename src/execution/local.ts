import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, readdir, stat as fsStat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { credentialPathReason, resolveWithinCwd } from "../tools/path.js";
import { BoundedTextBuffer, terminateProcessTree } from "../tools/process.js";
import {
  BackendError,
  DEFAULT_EXEC_TIMEOUT_MS,
  MAX_BACKEND_OUTPUT_CHARS,
  buildBackendEnvironment,
  type BackendDirEntry,
  type BackendReadOptions,
  type BackendStat,
  type BackendWriteOptions,
  type EnvironmentPolicy,
  type ExecRequest,
  type ExecResult,
  type ExecutionBackend,
  type ExecutionBackendCapabilities,
} from "./types.js";

export interface LocalBackendOptions {
  /** Workspace boundary: all file paths and exec cwd must stay inside it. */
  workspaceRoot: string;
  /** Child environment policy; defaults to "host" to preserve local CLI behavior. */
  envPolicy?: EnvironmentPolicy;
  maxOutputChars?: number;
  defaultTimeoutMs?: number;
}

interface ActiveExecution {
  cancel: () => void;
}

/**
 * Host execution backend (AU-91). Owns spawning, bounded capture, timeout,
 * cancellation and workspace path enforcement so tools no longer call
 * `node:child_process` / `node:fs` directly.
 *
 * IMPORTANT: LocalBackend is NOT an OS filesystem sandbox. Workspace and
 * credential-path checks apply to in-process file operations and the shell's
 * cwd; spawned shell processes still run with host user permissions and
 * unrestricted network and can read or write outside the workspace. Use
 * SandboxBackend (--sandbox workspace / strict) for OS-level isolation.
 */
export class LocalBackend implements ExecutionBackend {
  readonly id = "local";
  readonly capabilities: ExecutionBackendCapabilities;
  readonly workspaceRoot: string;
  private readonly envPolicy: EnvironmentPolicy;
  private readonly maxOutputChars: number;
  private readonly defaultTimeoutMs: number;
  private readonly active = new Map<string, ActiveExecution>();

  constructor(options: LocalBackendOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.envPolicy = options.envPolicy ?? "host";
    this.maxOutputChars = options.maxOutputChars ?? MAX_BACKEND_OUTPUT_CHARS;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    this.capabilities = {
      kind: "local",
      local: true,
      localFiles: true,
      sandboxed: false,
      available: true,
      exec: true,
      fileRead: true,
      fileWrite: true,
      directoryList: true,
      stat: true,
      cancel: true,
      cleanup: true,
      environment: this.envPolicy,
      inheritsHostEnvironment: this.envPolicy === "host",
      network: "host",
      maxOutputChars: this.maxOutputChars,
    };
  }

  /** Resolve a path inside the workspace; throws on escape or credential carrier. */
  resolveWorkspacePath(input: string): string {
    const abs = resolveWithinCwd(this.workspaceRoot, input);
    if (abs) return abs;
    const candidate = resolve(this.workspaceRoot, input);
    const reason = credentialPathReason(candidate);
    if (reason) throw new BackendError("credential_path", reason);
    throw new BackendError("outside_workspace", `path outside cwd: ${input}`);
  }

  private failed(error: string, extra: Partial<ExecResult> = {}): ExecResult {
    return {
      id: extra.id ?? randomUUID(),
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
      ...extra,
    };
  }

  exec(request: ExecRequest): Promise<ExecResult> {
    const id = request.id ?? randomUUID();
    if (request.args !== undefined && (!Array.isArray(request.args) || request.args.some((a) => typeof a !== "string"))) {
      return Promise.resolve(this.failed("args must be an array of strings", { id }));
    }
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1) {
      return Promise.resolve(this.failed("timeoutMs must be a positive integer", { id }));
    }
    if (request.maxOutputChars !== undefined && (!Number.isInteger(request.maxOutputChars) || request.maxOutputChars < 1)) {
      return Promise.resolve(this.failed("maxOutputChars must be a positive integer", { id }));
    }
    if (request.signal?.aborted) {
      return Promise.resolve(this.failed("aborted by user", { id, aborted: true }));
    }

    let cwd: string;
    try {
      cwd = this.resolveWorkspacePath(request.cwd ?? ".");
    } catch (err) {
      return Promise.resolve(this.failed(err instanceof Error ? err.message : String(err), { id }));
    }

    const limit = Math.min(request.maxOutputChars ?? this.maxOutputChars, this.maxOutputChars);
    const env = buildBackendEnvironment(this.envPolicy, request.env);
    const label = request.label ?? "command";
    const startedAt = Date.now();

    return new Promise<ExecResult>((resolvePromise) => {
      let child: ChildProcess;
      try {
        child =
          request.args !== undefined
            ? spawn(request.command, request.args, {
                cwd,
                env,
                detached: process.platform !== "win32",
                stdio: ["ignore", "pipe", "pipe"],
              })
            : spawn(request.command, {
                shell: true,
                cwd,
                env,
                detached: process.platform !== "win32",
                stdio: ["ignore", "pipe", "pipe"],
              });
      } catch (err) {
        resolvePromise(this.failed(err instanceof Error ? err.message : String(err), { id, durationMs: Date.now() - startedAt }));
        return;
      }

      const stdout = new BoundedTextBuffer(limit);
      const stderr = new BoundedTextBuffer(limit);
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const output = (): string =>
        (stdout.toString() + (stderr.toString() ? `\n[stderr]\n${stderr.toString()}` : "")).trim();
      const truncated = (): boolean => stdout.truncated || stderr.truncated;
      const stopTree = (): void => {
        terminateProcessTree(child, "SIGTERM");
        setTimeout(() => terminateProcessTree(child, "SIGKILL"), 250);
      };
      const finish = (partial: {
        ok: boolean;
        exitCode: number | null;
        timedOut: boolean;
        aborted: boolean;
        cancelled: boolean;
        error?: string;
      }): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        request.signal?.removeEventListener("abort", abort);
        this.active.delete(id);
        const result: ExecResult = {
          id,
          backend: this.id,
          ok: partial.ok,
          stdout: stdout.toString(),
          stderr: stderr.toString(),
          output: output(),
          truncated: truncated(),
          exitCode: partial.exitCode,
          timedOut: partial.timedOut,
          aborted: partial.aborted,
          cancelled: partial.cancelled,
          durationMs: Date.now() - startedAt,
          ...(partial.error !== undefined ? { error: partial.error } : {}),
        };
        resolvePromise(result);
      };
      const abort = (): void => {
        stopTree();
        finish({ ok: false, exitCode: null, timedOut: false, aborted: true, cancelled: false, error: "aborted by user" });
      };
      const cancel = (): void => {
        stopTree();
        finish({ ok: false, exitCode: null, timedOut: false, aborted: false, cancelled: true, error: "cancelled" });
      };

      this.active.set(id, { cancel });
      timer = setTimeout(() => {
        stopTree();
        finish({
          ok: false,
          exitCode: null,
          timedOut: true,
          aborted: false,
          cancelled: false,
          error: `${label} timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);
      request.signal?.addEventListener("abort", abort, { once: true });
      if (request.signal?.aborted) abort();

      child.stdout?.on("data", (data: Buffer) => stdout.append(data.toString()));
      child.stderr?.on("data", (data: Buffer) => stderr.append(data.toString()));
      child.on("error", (err) => {
        stopTree();
        finish({ ok: false, exitCode: null, timedOut: false, aborted: false, cancelled: false, error: err.message });
      });
      child.on("close", (code) => {
        if (code === 0) {
          finish({ ok: true, exitCode: 0, timedOut: false, aborted: false, cancelled: false });
        } else {
          finish({
            ok: false,
            exitCode: code,
            timedOut: false,
            aborted: false,
            cancelled: false,
            error: `exit code ${code ?? "unknown"}`,
          });
        }
      });
    });
  }

  async cancel(execId?: string): Promise<number> {
    let cancelled = 0;
    for (const [id, execution] of [...this.active]) {
      if (execId !== undefined && id !== execId) continue;
      execution.cancel();
      cancelled += 1;
    }
    return cancelled;
  }

  async cleanup(): Promise<void> {
    await this.cancel();
  }

  async stat(path: string): Promise<BackendStat> {
    const abs = this.resolveWorkspacePath(path);
    const info = await fsStat(abs);
    return {
      isFile: () => info.isFile(),
      isDirectory: () => info.isDirectory(),
      size: info.size,
    };
  }

  read(path: string, options?: { encoding?: "utf8"; maxBytes?: number }): Promise<string>;
  read(path: string, options: { encoding: "buffer"; maxBytes?: number }): Promise<Buffer>;
  async read(path: string, options: BackendReadOptions = {}): Promise<string | Buffer> {
    const abs = this.resolveWorkspacePath(path);
    if (options.maxBytes !== undefined) {
      const info = await fsStat(abs);
      if (info.size > options.maxBytes) {
        throw new BackendError("too_large", `file too large: ${String(info.size)} bytes (max ${String(options.maxBytes)})`);
      }
    }
    if (options.encoding === "buffer") return readFile(abs);
    return readFile(abs, "utf8");
  }

  async write(path: string, data: string | Buffer, options: BackendWriteOptions = {}): Promise<void> {
    const abs = this.resolveWorkspacePath(path);
    if (options.createParents !== false) await mkdir(dirname(abs), { recursive: true });
    if (typeof data === "string") await writeFile(abs, data, "utf8");
    else await writeFile(abs, data);
    if (options.mode !== undefined) await chmod(abs, options.mode);
  }

  async readDir(path: string): Promise<BackendDirEntry[]> {
    const abs = this.resolveWorkspacePath(path);
    const entries = await readdir(abs, { withFileTypes: true });
    return entries
      .map((entry) => ({
        name: entry.name,
        isFile: () => entry.isFile(),
        isDirectory: () => entry.isDirectory(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
