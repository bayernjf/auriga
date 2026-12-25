/**
 * Execution backend abstraction (AU-91).
 *
 * One interface for command execution and workspace file operations so built-in
 * tools do not bind themselves to `node:child_process` or `node:fs` directly.
 * LocalBackend is the host implementation; SandboxBackend wraps it with the
 * macOS workspace sandbox. Future SSH/Container backends implement the same
 * interface and must not inherit host environment variables or host file
 * permissions by default: their capabilities declare `local: false`,
 * `localFiles: false` and an explicit/minimal environment policy.
 */

/** Default per-execution timeout when a caller does not specify one. */
export const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
/** Per-stream capture limit used by local execution unless overridden. */
export const MAX_BACKEND_OUTPUT_CHARS = 262_144;

export type ExecutionBackendKind = "local" | "sandbox" | "ssh" | "container";
export type ConfiguredBackendKind = "local" | "sandbox";

/** How a backend builds the child environment for `exec`. */
export type EnvironmentPolicy = "host" | "filtered" | "minimal";

export interface ExecutionBackendCapabilities {
  kind: ExecutionBackendKind;
  /** True when the backend executes on this host (local or host sandbox). */
  local: boolean;
  /** True when file operations reach this host's filesystem. */
  localFiles: boolean;
  sandboxed: boolean;
  /** False when the backend cannot run (for example sandbox on Linux). */
  available: boolean;
  unavailableReason?: string;
  exec: boolean;
  fileRead: boolean;
  fileWrite: boolean;
  directoryList: boolean;
  stat: boolean;
  cancel: boolean;
  cleanup: boolean;
  environment: EnvironmentPolicy;
  /** Non-local backends must set this false (no host env/credential inheritance). */
  inheritsHostEnvironment: boolean;
  network: "host" | "denied" | "allowed";
  /** Maximum characters captured per stream (stdout/stderr independently). */
  maxOutputChars: number;
}

export interface ExecRequest {
  /** Shell command string, or executable path when `args` is provided. */
  command: string;
  /** Direct argv (no shell) when present. */
  args?: string[];
  /** Working directory; defaults to the backend workspace root. */
  cwd?: string;
  /** Per-execution timeout; defaults to DEFAULT_EXEC_TIMEOUT_MS. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Per-stream capture limit; clamped to the backend capability. */
  maxOutputChars?: number;
  /** Explicit environment overlay applied on top of the backend policy. */
  env?: Record<string, string | undefined>;
  /** Label used in timeout errors ("command", "script", ...). */
  label?: string;
  /** Optional execution id for `cancel(execId)`; generated when omitted. */
  id?: string;
}

export interface ExecResult {
  id: string;
  backend: string;
  ok: boolean;
  stdout: string;
  stderr: string;
  /** Combined stdout + stderr block as tools present it. */
  output: string;
  truncated: boolean;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  cancelled: boolean;
  error?: string;
  durationMs: number;
}

export interface BackendStat {
  isFile(): boolean;
  isDirectory(): boolean;
  size: number;
}

export interface BackendDirEntry {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

export interface BackendReadOptions {
  encoding?: "utf8" | "buffer";
  /** Refuse files larger than this many bytes. */
  maxBytes?: number;
}

export interface BackendWriteOptions {
  /** Create missing parent directories (default true). */
  createParents?: boolean;
  /** Optional file mode applied after write. */
  mode?: number;
}

export type BackendErrorCode =
  | "outside_workspace"
  | "credential_path"
  | "too_large"
  | "unsupported"
  | "io";

export class BackendError extends Error {
  readonly code: BackendErrorCode;
  constructor(code: BackendErrorCode, message: string) {
    super(message);
    this.name = "BackendError";
    this.code = code;
  }
}

export interface ExecutionBackend {
  readonly id: string;
  readonly capabilities: ExecutionBackendCapabilities;

  exec(request: ExecRequest): Promise<ExecResult>;
  /** Cancel matching active executions (all when execId is omitted); returns how many were cancelled. */
  cancel(execId?: string): Promise<number>;

  stat(path: string): Promise<BackendStat>;
  read(path: string, options?: { encoding?: "utf8"; maxBytes?: number }): Promise<string>;
  read(path: string, options: { encoding: "buffer"; maxBytes?: number }): Promise<Buffer>;
  write(path: string, data: string | Buffer, options?: BackendWriteOptions): Promise<void>;
  readDir(path: string): Promise<BackendDirEntry[]>;
  /** Release backend resources; local backends cancel active executions. */
  cleanup(): Promise<void>;
}

const SENSITIVE_ENV_NAME = /(^|_)(api_?key|access_?key|secret|token|password|passwd|credential|cookie|auth|session|key)(_|$)/i;

/** Keys that look like credentials are stripped from filtered/minimal child environments. */
export function isSensitiveEnvKey(key: string): boolean {
  return SENSITIVE_ENV_NAME.test(key);
}

/** Build the child environment for a policy, then apply explicit overrides. */
export function buildBackendEnvironment(
  policy: EnvironmentPolicy,
  overlay?: Record<string, string | undefined>,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  let env: NodeJS.ProcessEnv;
  if (policy === "host") {
    env = { ...source };
  } else if (policy === "filtered") {
    env = {};
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined && !isSensitiveEnvKey(key)) env[key] = value;
    }
  } else {
    // Minimal: enough to find executables and keep output readable, no home,
    // no proxy/credential variables inherited from the host.
    env = {};
    for (const key of ["PATH", "LANG", "LC_ALL", "TERM", "TMPDIR", "TZ"]) {
      const value = source[key];
      if (value !== undefined) env[key] = value;
    }
    if (env.PATH === undefined) env.PATH = "/usr/local/bin:/usr/bin:/bin";
  }
  if (overlay) {
    for (const [key, value] of Object.entries(overlay)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
  return env;
}
