import { readFileSync } from "node:fs";
import type { McpServerSpec } from "./load.js";

/** A configuration problem the user can fix; the CLI turns it into exit 2. */
export class McpConfigError extends Error {}

const SERVER_NAME = /^[A-Za-z0-9_-]+$/;

/** One stdio MCP server, ready to load. */
export interface McpServerEntry extends McpServerSpec {
  args: string[];
}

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

function parseEntry(name: string, raw: unknown, where: string): McpServerEntry {
  if (!isRecord(raw)) throw new McpConfigError(`${where}: server "${name}" must be an object`);
  // Only stdio is supported. Naming another transport is a config error rather
  // than a silent skip, so a user never believes a server is connected.
  for (const key of ["type", "url", "headers"]) {
    if (key in raw) {
      throw new McpConfigError(
        `${where}: server "${name}" uses "${key}"; only stdio MCP servers are supported`,
      );
    }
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
  };
}

/** Parse one `--mcp-config` document: `{ "mcpServers": { "<name>": { command, args, env } } }`. */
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
