import { dirname, isAbsolute, resolve } from "node:path";
import type {
  BackendDirEntry,
  BackendStat,
  BackendWriteOptions,
  ExecRequest,
  ExecResult,
  ExecutionBackend,
  ExecutionBackendCapabilities,
} from "../../src/execution/index.js";

export interface MemoryBackendOptions {
  workspaceRoot?: string;
  files?: Record<string, string | Buffer>;
  dirs?: string[];
  exec?: (request: ExecRequest) => ExecResult | Promise<ExecResult>;
  capabilities?: Partial<ExecutionBackendCapabilities>;
}

/** In-memory backend used to prove tools go through the injected backend, not host fs/spawn. */
export class MemoryBackend implements ExecutionBackend {
  readonly id = "memory";
  readonly workspaceRoot: string;
  readonly capabilities: ExecutionBackendCapabilities;
  readonly files = new Map<string, string | Buffer>();
  readonly dirs = new Set<string>();
  readonly execCalls: ExecRequest[] = [];
  readonly readCalls: string[] = [];
  readonly writeCalls: Array<{ path: string; data: string | Buffer }> = [];
  readonly readDirCalls: string[] = [];
  cleanupCalls = 0;
  private readonly execHandler: ((request: ExecRequest) => ExecResult | Promise<ExecResult>) | undefined;

  constructor(options: MemoryBackendOptions = {}) {
    this.workspaceRoot = options.workspaceRoot ?? "/virtual/ws";
    this.dirs.add(this.workspaceRoot);
    for (const [path, data] of Object.entries(options.files ?? {})) {
      const abs = this.abs(path);
      this.files.set(abs, data);
      let parent = dirname(abs);
      while (parent.length > 1) {
        this.dirs.add(parent);
        parent = dirname(parent);
      }
    }
    for (const dir of options.dirs ?? []) this.dirs.add(this.abs(dir));
    this.execHandler = options.exec;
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
      environment: "host",
      inheritsHostEnvironment: true,
      network: "host",
      maxOutputChars: 262_144,
      ...options.capabilities,
    };
  }

  private abs(input: string): string {
    return isAbsolute(input) ? resolve(input) : resolve(this.workspaceRoot, input);
  }

  async exec(request: ExecRequest): Promise<ExecResult> {
    this.execCalls.push(request);
    if (this.execHandler) return this.execHandler(request);
    return {
      id: request.id ?? "memory-exec",
      backend: this.id,
      ok: true,
      stdout: "ok",
      stderr: "",
      output: "ok",
      truncated: false,
      exitCode: 0,
      timedOut: false,
      aborted: false,
      cancelled: false,
      durationMs: 0,
    };
  }

  async cancel(): Promise<number> {
    return 0;
  }

  async cleanup(): Promise<void> {
    this.cleanupCalls += 1;
  }

  async stat(path: string): Promise<BackendStat> {
    const abs = this.abs(path);
    if (this.files.has(abs)) {
      const data = this.files.get(abs)!;
      return { isFile: () => true, isDirectory: () => false, size: Buffer.byteLength(data) };
    }
    if (this.dirs.has(abs)) {
      return { isFile: () => false, isDirectory: () => true, size: 0 };
    }
    throw new Error(`ENOENT: no such file or directory, stat '${abs}'`);
  }

  read(path: string, options?: { encoding?: "utf8"; maxBytes?: number }): Promise<string>;
  read(path: string, options: { encoding: "buffer"; maxBytes?: number }): Promise<Buffer>;
  async read(path: string, options: { encoding?: "utf8" | "buffer"; maxBytes?: number } = {}): Promise<string | Buffer> {
    const abs = this.abs(path);
    this.readCalls.push(abs);
    const data = this.files.get(abs);
    if (data === undefined) throw new Error(`ENOENT: no such file or directory, open '${abs}'`);
    const size = Buffer.byteLength(data);
    if (options.maxBytes !== undefined && size > options.maxBytes) {
      throw new Error(`file too large: ${String(size)} bytes (max ${String(options.maxBytes)})`);
    }
    if (options.encoding === "buffer") return Buffer.isBuffer(data) ? data : Buffer.from(data);
    return Buffer.isBuffer(data) ? data.toString("utf8") : data;
  }

  async write(path: string, data: string | Buffer, options: BackendWriteOptions = {}): Promise<void> {
    const abs = this.abs(path);
    this.writeCalls.push({ path: abs, data });
    if (options.createParents !== false) {
      let parent = dirname(abs);
      while (parent.length > 1) {
        this.dirs.add(parent);
        parent = dirname(parent);
      }
    }
    this.files.set(abs, data);
  }

  async readDir(path: string): Promise<BackendDirEntry[]> {
    const abs = this.abs(path);
    this.readDirCalls.push(abs);
    if (!this.dirs.has(abs)) throw new Error(`ENOENT: no such file or directory, scandir '${abs}'`);
    const names = new Set<string>();
    const prefix = `${abs.replace(/\/$/, "")}/`;
    for (const dir of this.dirs) {
      if (!dir.startsWith(prefix)) continue;
      const rest = dir.slice(prefix.length);
      if (rest !== "" && !rest.includes("/")) names.add(rest);
    }
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      if (rest !== "" && !rest.includes("/")) names.add(rest);
    }
    return [...names].sort((a, b) => a.localeCompare(b)).map((name) => {
      const child = `${prefix}${name}`;
      return {
        name,
        isFile: () => this.files.has(child),
        isDirectory: () => this.dirs.has(child),
      };
    });
  }
}
