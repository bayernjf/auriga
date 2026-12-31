import { readFileSync } from "node:fs";

/** A configuration problem the user can fix; the CLI turns it into exit 2. */
export class McpConfigError extends Error {}

const SERVER_NAME = /^[A-Za-z0-9_-]+$/;

/** One stdio MCP server, ready to load. */
export interface McpStdioEntry {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Per-request timeout in milliseconds (default 30s). */
  timeoutMs?: number;
  /** Preferred protocol revision, e.g. "2026-07-28" for stateless with legacy fallback. */
  protocolVersion?: string;
  /** Persist resource subscriptions across process restarts (default on for CLI/ACP). */
  persistSubscriptions?: boolean;
  /** Optional custom path to the JSON subscription store file. */
  subscriptionFile?: string;
}

/** One HTTP-based MCP server, ready to load. */
export interface McpHttpEntry {
  name: string;
  url: string;
  headers?: Record<string, string>;
  /** Present only for legacy SSE configs (`type: "sse"`); otherwise Streamable HTTP. */
  transport?: "sse";
  /** Per-request timeout in milliseconds (default 30s). */
  timeoutMs?: number;
  /** Preferred protocol revision, e.g. "2026-07-28" for stateless with legacy fallback. */
  protocolVersion?: string;
  /** Persist resource subscriptions across process restarts (default on for CLI/ACP). */
  persistSubscriptions?: boolean;
  /** Optional custom path to the JSON subscription store file. */
  subscriptionFile?: string;
}

export type McpServerEntry = McpStdioEntry | McpHttpEntry;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Server names become part of a tool name, so they stay in a narrow charset. */
export function assertMcpServerName(name: string): void {
  if (!SERVER_NAME.test(name)) {
    throw new McpConfigError(
      `invalid MCP server name "${name}": only letters, digits, "-" and "_" are allowed`,
    );
  }
}

function parseTimeoutMs(raw: unknown, name: string, where: string): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new McpConfigError(`${where}: server "${name}" has an invalid "timeoutMs" (must be a positive integer)`);
  }
  return raw;
}

function parseEntry(name: string, raw: unknown, where: string): McpServerEntry {
  if (!isRecord(raw)) throw new McpConfigError(`${where}: server "${name}" must be an object`);
  const type = raw.type;
  if (type !== undefined && type !== "stdio" && type !== "http" && type !== "sse") {
    throw new McpConfigError(
      `${where}: server "${name}" has unsupported type "${String(type)}"; only "stdio", "http" and "sse" are supported`,
    );
  }
  const timeoutMs = parseTimeoutMs(raw.timeoutMs, name, where);
  let protocolVersion: string | undefined;
  if (raw.protocolVersion !== undefined) {
    if (typeof raw.protocolVersion !== "string" || raw.protocolVersion.length === 0) {
      throw new McpConfigError(`${where}: server "${name}" has an invalid "protocolVersion" (must be a non-empty string)`);
    }
    protocolVersion = raw.protocolVersion;
  }
  if (raw.persistSubscriptions !== undefined && typeof raw.persistSubscriptions !== "boolean") {
    throw new McpConfigError(`${where}: server "${name}" has an invalid "persistSubscriptions" (must be a boolean)`);
  }
  if (raw.subscriptionFile !== undefined && (typeof raw.subscriptionFile !== "string" || raw.subscriptionFile.length === 0)) {
    throw new McpConfigError(`${where}: server "${name}" has an invalid "subscriptionFile" (must be a non-empty string)`);
  }
  const hasUrl = raw.url !== undefined;
  const hasCommand = raw.command !== undefined;
  const isHttp = type === "http" || type === "sse" || (type === undefined && hasUrl);

  if (isHttp) {
    // A server cannot be both stdio and HTTP; mixing the two shapes is a config
    // mistake, not something to silently pick a winner from.
    if (hasCommand) {
      throw new McpConfigError(`${where}: server "${name}" cannot mix "command" and "url"`);
    }
    if (!hasUrl || typeof raw.url !== "string" || raw.url.length === 0) {
      throw new McpConfigError(`${where}: server "${name}" needs an "url"`);
    }
    const headers = raw.headers;
    if (headers !== undefined && (!isRecord(headers) || Object.values(headers).some((value) => typeof value !== "string"))) {
      throw new McpConfigError(`${where}: server "${name}" has a non-string "headers" value`);
    }
    return {
      name,
      url: raw.url,
      ...(type === "sse" ? { transport: "sse" as const } : {}),
      ...(headers ? { headers: headers as Record<string, string> } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    ...(raw.persistSubscriptions !== undefined ? { persistSubscriptions: raw.persistSubscriptions } : {}),
    ...(raw.subscriptionFile !== undefined ? { subscriptionFile: raw.subscriptionFile as string } : {}),
      ...(raw.persistSubscriptions !== undefined ? { persistSubscriptions: raw.persistSubscriptions } : {}),
      ...(raw.subscriptionFile !== undefined ? { subscriptionFile: raw.subscriptionFile as string } : {}),
    };
  }

  if (hasUrl) {
    throw new McpConfigError(`${where}: server "${name}" cannot mix "command" and "url"`);
  }
  const command = raw.command;
  if (typeof command !== "string" || command.length === 0) {
    throw new McpConfigError(`${where}: server "${name}" needs a "command"`);
  }
  const args = raw.args ?? [];
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
    throw new McpConfigError(`${where}: server "${name}" has a non-string "args" entry`);
  }
  const env = raw.env;
  if (env !== undefined && (!isRecord(env) || Object.values(env).some((value) => typeof value !== "string"))) {
    throw new McpConfigError(`${where}: server "${name}" has a non-string "env" value`);
  }
  return {
    name,
    command,
    args: args as string[],
    ...(env ? { env: env as Record<string, string> } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    ...(raw.persistSubscriptions !== undefined ? { persistSubscriptions: raw.persistSubscriptions } : {}),
    ...(raw.subscriptionFile !== undefined ? { subscriptionFile: raw.subscriptionFile as string } : {}),
  };
}

/** Parse one `--mcp-config` document: `{ "mcpServers": { "<name>": { command, args, env } | { url, headers } } }`. */
export function parseMcpConfig(text: string, where = "mcp config"): McpServerEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new McpConfigError(`${where}: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isRecord(data)) throw new McpConfigError(`${where}: expected an object`);
  const servers = data.mcpServers;
  if (!isRecord(servers)) throw new McpConfigError(`${where}: expected an "mcpServers" object`);

  return Object.entries(servers).map(([name, raw]) => {
    if (!SERVER_NAME.test(name)) {
      throw new McpConfigError(
        `${where}: invalid MCP server name "${name}": only letters, digits, "-" and "_" are allowed`,
      );
    }
    return parseEntry(name, raw, where);
  });
}

/** Read the config files in order; a later file overrides an earlier server of the same name. */
export function loadMcpConfig(paths: readonly string[]): McpServerEntry[] {
  const byName = new Map<string, McpServerEntry>();
  for (const path of paths) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      throw new McpConfigError(`mcp config not readable: ${path}`);
    }
    for (const entry of parseMcpConfig(text, `mcp config ${path}`)) byName.set(entry.name, entry);
  }
  return [...byName.values()];
}
