import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { defaultModelConfigPath, loadModelConfigFile, resolveModel } from "../model/config.js";
import { loadMcpConfig } from "../mcp/config.js";
import { defaultSettingsPath, loadHookSettings } from "../host/hooks/settings.js";
import { loadLspServers } from "../lsp/config.js";
import { sandboxBackendInfo, type SandboxBackendInfo } from "../tools/sandbox.js";

/**
 * `auriga doctor` — check the things a host needs before it drives auriga.
 *
 * Every check is local: nothing here opens a connection, so the command is
 * safe to run in a sandbox. Secrets are never printed: the model check reports
 * where the configuration came from and which endpoint it points at, not the
 * token or API key behind it.
 */

export type DoctorStatus = "ok" | "warn" | "fail";

export interface DoctorCheck {
  status: DoctorStatus;
  label: string;
  detail: string;
}

export interface DoctorOptions {
  env?: Record<string, string | undefined>;
  /** Home directory; injected so tests never touch the real `~/.auriga`. */
  home?: string;
  /** Explicit `--model-config` path; a missing file is a failure, not a fallback. */
  modelConfig?: string;
  nodeVersion?: string;
  /** `engines.node` from package.json, e.g. `>=22.0.0`. */
  engines?: string;
  /** Platform for the sandbox check; defaults to process.platform. */
  platform?: NodeJS.Platform;
  /** Override the bubblewrap path for the sandbox check (Linux). */
  bwrapPath?: string | null;
  /** Workspace used to look for node_modules/.bin in the LSP check. */
  cwd?: string;
  /** Override the TypeScript language-server path for the LSP check. */
  lspServerPath?: string | null;
  /** `--lsp-config` file to validate and inspect for the LSP check. */
  lspConfig?: string;
  /** `--mcp-config` files to validate; omitted means none configured. */
  mcpConfig?: readonly string[];
}

export interface DoctorReport {
  checks: DoctorCheck[];
  /** 0 when no check failed, 1 otherwise. */
  exitCode: number;
}

type Semver = [number, number, number];

function parseSemver(text: string): Semver | undefined {
  const match = text.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function atLeast(version: Semver, lower: Semver): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i]! > lower[i]!) return true;
    if (version[i]! < lower[i]!) return false;
  }
  return true;
}

function nodeCheck(opts: DoctorOptions): DoctorCheck {
  const label = "node";
  const version = opts.nodeVersion ?? process.versions.node;
  const engines = opts.engines ?? "";
  const lower = parseSemver(engines.replace(/^[^\d]*/, ""));
  if (!lower) {
    return { status: "warn", label, detail: `cannot read a lower bound from engines "${engines}" (running ${version})` };
  }
  const current = parseSemver(version);
  if (!current) {
    return { status: "warn", label, detail: `cannot parse the running version "${version}"` };
  }
  return atLeast(current, lower)
    ? { status: "ok", label, detail: `${version} satisfies ${engines}` }
    : { status: "fail", label, detail: `${version} is below ${engines}; upgrade Node` };
}

/** Where the model configuration came from; never the credential itself. */
function modelSourceLabel(
  env: Record<string, string | undefined>,
  home: string,
  explicitPath: string | undefined,
): string {
  if (explicitPath !== undefined) return `file ${explicitPath}`;
  if (env.MODEL_HUB_URL && env.MODEL_HUB_TOKEN) return "env MODEL_HUB_URL";
  if (env.MODEL_HUB_BASE_URL && env.MODEL_HUB_API_KEY && env.MODEL_NAME) return "env MODEL_HUB_BASE_URL";
  return `file ${defaultModelConfigPath(home)}`;
}

function modelCheck(opts: DoctorOptions): DoctorCheck {
  const label = "model config";
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  try {
    // An explicitly requested file is checked as given: env must not hide a
    // path the caller asked about, and a missing file is a failure.
    const resolved =
      opts.modelConfig !== undefined
        ? loadModelConfigFile(opts.modelConfig)
        : resolveModel({ env, home });
    if (resolved.kind === "mock") {
      return {
        status: "fail",
        label,
        detail:
          "no model configured; set MODEL_HUB_URL + MODEL_HUB_TOKEN, MODEL_HUB_BASE_URL + MODEL_HUB_API_KEY + MODEL_NAME, " +
          `or write ${defaultModelConfigPath(home)}`,
      };
    }
    const endpoint = resolved.kind === "hub" ? resolved.hubUrl : resolved.baseUrl;
    const source = modelSourceLabel(env, home, opts.modelConfig);
    return { status: "ok", label, detail: `${resolved.kind} from ${source} → ${endpoint}` };
  } catch (err) {
    return { status: "fail", label, detail: err instanceof Error ? err.message : String(err) };
  }
}

function sessionDirCheck(opts: DoctorOptions): DoctorCheck {
  const label = "session dir";
  const home = opts.home ?? homedir();
  const dir = join(home, ".auriga", "sessions");
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return { status: "ok", label, detail: `writable: ${dir}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { status: "fail", label, detail: `not writable: ${dir} (${message})` };
  }
}

/** Human-readable sandbox backend status for `doctor`. */
function describeSandbox(info: SandboxBackendInfo): string {
  if (!info.available) {
    const reason = info.reason ?? "no workspace sandbox wrapper is available";
    return `${info.platform}: unavailable (${reason})`;
  }
  const path = info.wrapperPath !== undefined ? ` at ${info.wrapperPath}` : "";
  return `${info.platform}: ${info.wrapper}${path}; read isolation supported`;
}

/**
 * Report the host's workspace sandbox (sandbox-exec on macOS, bubblewrap on
 * Linux). The sandbox is opt-in — `local` remains the default — so an absent
 * wrapper is a warning, not a failure: eval/improve still run, but fall back
 * to the unsandboxed local backend.
 */
function sandboxCheck(opts: DoctorOptions): DoctorCheck {
  const label = "sandbox";
  const platform = opts.platform ?? process.platform;
  const info = sandboxBackendInfo(platform, opts.bwrapPath);
  return { status: info.available ? "ok" : "warn", label, detail: describeSandbox(info) };
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolve an executable name or path in the workspace or PATH without spawning it. */
function findExecutable(command: string, opts: DoctorOptions): string | undefined {
  if (command.includes("/") || command.includes("\\")) {
    return isExecutableFile(command) ? command : undefined;
  }
  const cwd = opts.cwd ?? process.cwd();
  const pathEnv = (opts.env ?? process.env).PATH ?? (opts.env ?? process.env).Path ?? "";
  const candidates = [join(cwd, "node_modules", ".bin", command)];
  for (const dir of pathEnv.split(delimiter)) {
    if (dir.length > 0) candidates.push(join(dir, command));
  }
  return candidates.find(isExecutableFile);
}

/** Locate `typescript-language-server` in the workspace or PATH without spawning it. */
function findTypescriptLanguageServer(opts: DoctorOptions): string | undefined {
  if (opts.lspServerPath === null) return undefined;
  if (opts.lspServerPath !== undefined) {
    return isExecutableFile(opts.lspServerPath) ? opts.lspServerPath : undefined;
  }
  return findExecutable("typescript-language-server", opts);
}

/**
 * LSP diagnostics are on by default for ordinary CLI/ACP sessions, but a
 * missing language server is skipped silently. Report availability as a
 * warning (not a failure) so `doctor` explains why diagnostics may not appear.
 * A `--lsp-config` file is validated strictly (invalid config is a failure,
 * matching the CLI's exit 2 behavior); configured server names and
 * availability are reported without printing args or initialization options.
 */
function lspCheck(opts: DoctorOptions): DoctorCheck {
  const label = "lsp";
  let customDetails: string[] = [];
  let missingCustom = false;
  if (opts.lspConfig !== undefined) {
    try {
      const servers = loadLspServers(opts.lspConfig);
      // loadLspServers appends the built-in TypeScript profile last.
      const custom = servers.slice(0, -1);
      customDetails = custom.map((server) => {
        const available = findExecutable(server.command, opts) !== undefined;
        if (!available) missingCustom = true;
        return `${server.name} (${available ? "available" : "missing"})`;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { status: "fail", label, detail: `--lsp-config ${opts.lspConfig}: ${message}` };
    }
  }
  const found = findTypescriptLanguageServer(opts);
  const customSummary =
    opts.lspConfig !== undefined
      ? `${customDetails.length} custom server(s) from ${opts.lspConfig}${customDetails.length > 0 ? `: ${customDetails.join(", ")}` : ""}`
      : "";
  if (opts.lspConfig !== undefined) {
    const tsSummary =
      found !== undefined
        ? `typescript-language-server at ${found}`
        : "typescript-language-server not found; built-in TS profile skipped";
    const detail = `${customSummary}; ${tsSummary}; post-edit diagnostics default on (--no-lsp disables)`;
    const status = missingCustom || (found === undefined && customDetails.length === 0) ? "warn" : "ok";
    return { status, label, detail };
  }
  if (found !== undefined) {
    return {
      status: "ok",
      label,
      detail: `typescript-language-server at ${found}; post-edit diagnostics default on (--no-lsp disables)`,
    };
  }
  return {
    status: "warn",
    label,
    detail:
      "typescript-language-server not found in node_modules/.bin or PATH; default --lsp silently skips diagnostics (install it or pass --no-lsp)",
  };
}

/**
 * Validate `--mcp-config` files without starting servers or printing values.
 * Invalid config is a failure (sessions would exit 2 on it); no files is fine.
 */
function mcpConfigCheck(opts: DoctorOptions): DoctorCheck {
  const label = "mcp config";
  const paths = opts.mcpConfig ?? [];
  if (paths.length === 0) {
    return { status: "ok", label, detail: "none specified (pass --mcp-config <file> to validate)" };
  }
  try {
    const servers = loadMcpConfig(paths);
    if (servers.length === 0) {
      return { status: "warn", label, detail: `no servers defined in ${paths.join(", ")}` };
    }
    const names = servers.map((server) => server.name).join(", ");
    return { status: "ok", label, detail: `${servers.length} server(s): ${names} (validated ${paths.length} file(s))` };
  } catch (err) {
    return { status: "fail", label, detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Validate the optional user-level `~/.auriga/settings.json` hook config.
 * A missing file is fine; a malformed file is a warning because sessions
 * already treat it as non-fatal and continue without hooks. Command strings
 * are never printed.
 */
function hooksCheck(opts: DoctorOptions): DoctorCheck {
  const label = "hooks";
  const home = opts.home ?? homedir();
  const path = defaultSettingsPath(home);
  if (!existsSync(path)) {
    return { status: "ok", label, detail: `no settings file at ${path} (optional)` };
  }
  try {
    const settings = loadHookSettings(path);
    const events = Object.keys(settings);
    const commands = Object.values(settings).reduce(
      (total, matchers) => total + (matchers ?? []).reduce((sum, matcher) => sum + matcher.hooks.length, 0),
      0,
    );
    if (events.length === 0) {
      return { status: "ok", label, detail: `no hook events configured in ${path}` };
    }
    return {
      status: "ok",
      label,
      detail: `${events.length} event(s), ${commands} command(s) in ${path}`,
    };
  } catch (err) {
    return {
      status: "warn",
      label,
      detail: `${err instanceof Error ? err.message : String(err)} (hooks disabled; session continues without them)`,
    };
  }
}

/**
 * Run every check.
 */
export function runDoctor(opts: DoctorOptions = {}): DoctorReport {
  const checks = [
    nodeCheck(opts),
    modelCheck(opts),
    sessionDirCheck(opts),
    sandboxCheck(opts),
    lspCheck(opts),
    mcpConfigCheck(opts),
    hooksCheck(opts),
  ];
  return { checks, exitCode: checks.some((c) => c.status === "fail") ? 1 : 0 };
}

export interface AcpSelfCheckOptions {
  /** CLI entry to spawn; defaults to the entry this process was started with. */
  entry?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** How long the handshake may take before the check fails. */
  timeoutMs?: number;
}

interface InitializeResult {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: Record<string, unknown>;
  authMethods?: Array<{ id?: string }>;
}

/**
 * `doctor --acp`: start `auriga acp` as a child process and complete the
 * handshake, then report the protocol version and the capabilities the agent
 * declared. The child runs with `--mock` and is never prompted, so the check
 * needs no credentials and writes nothing.
 */
export async function acpSelfCheck(opts: AcpSelfCheckOptions = {}): Promise<DoctorCheck> {
  const label = "acp";
  const entry = opts.entry ?? process.argv[1] ?? "";
  if (!entry) return { status: "fail", label, detail: "cannot find the auriga entry to spawn" };

  return await new Promise<DoctorCheck>((resolveCheck) => {
    const child = spawn(process.execPath, [entry, "acp", "--mock"], {
      cwd: opts.cwd ?? process.cwd(),
      env: opts.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "";
    let stderr = "";
    let settled = false;
    const finish = (check: DoctorCheck): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolveCheck(check);
    };
    const timer = setTimeout(
      () => finish({ status: "fail", label, detail: `no handshake within ${opts.timeoutMs ?? 10000}ms${stderr ? ` (${stderr.trim().slice(0, 200)})` : ""}` }),
      opts.timeoutMs ?? 10000,
    );

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => finish({ status: "fail", label, detail: `cannot start ${entry}: ${err.message}` }));
    child.on("exit", (code) => {
      finish({ status: "fail", label, detail: `auriga acp exited with code ${code} before the handshake${stderr ? ` (${stderr.trim().slice(0, 200)})` : ""}` });
    });
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim().length === 0) continue;
        let message: { id?: unknown; result?: InitializeResult; error?: { message?: string } };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          finish({ status: "fail", label, detail: `stdout carried a line that is not JSON-RPC: ${line.slice(0, 120)}` });
          return;
        }
        if (message.id !== 1) continue;
        if (message.error) {
          finish({ status: "fail", label, detail: `handshake failed: ${message.error.message ?? "unknown error"}` });
          return;
        }
        const result = message.result ?? {};
        finish({ status: "ok", label, detail: describeHandshake(result) });
        return;
      }
    });

    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`,
    );
  });
}

function describeHandshake(result: InitializeResult): string {
  const agent = result.agentInfo?.name ? `${result.agentInfo.name} ${result.agentInfo.version ?? ""}`.trim() : "unknown agent";
  const capabilities = result.agentCapabilities ?? {};
  const declared = Object.entries(capabilities)
    .map(([key, value]) => `${key}=${describeCapability(value)}`)
    .join(", ");
  const auth = (result.authMethods ?? []).map((method) => method.id ?? "?").join(", ") || "none";
  return `protocolVersion ${result.protocolVersion ?? "?"}; ${agent}; capabilities: ${declared || "none declared"}; authMethods: ${auth}`;
}

function describeCapability(value: unknown): string {
  if (value === null || value === undefined) return "unset";
  if (typeof value !== "object") return String(value);
  return Object.entries(value as Record<string, unknown>)
    .map(([key, inner]) => `${key}=${String(inner)}`)
    .join("/") || "{}";
}

/** One line per check: `[ok] label: detail`. */
export function formatDoctorReport(report: DoctorReport): string {
  return `${report.checks.map((c) => `[${c.status}] ${c.label}: ${c.detail}`).join("\n")}\n`;
}
