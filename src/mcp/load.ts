import type { PluginHost } from "../plugin/types.js";
import { McpClient } from "./client.js";
import { StdioMcpTransport } from "./stdio.js";
import { registerMcpPrompts, registerMcpResources, registerMcpTools } from "./adapter.js";
import { assertMcpServerName, McpConfigError } from "./config.js";
import { redactSecrets } from "./redact.js";
import type { McpServerInfo } from "./types.js";

/** One stdio MCP server to connect: the command is an executable, never a shell line. */
export interface McpServerSpec {
  name: string;
  command: string;
  args?: string[];
  /** Credentials for the child, merged over the process environment. */
  env?: Record<string, string>;
}

/** Result of loading one stdio MCP server into a host. */
export interface LoadedMcpServer {
  name: string;
  serverInfo: McpServerInfo;
  /** Tools actually registered; a name that is already taken is left alone. */
  toolCount: number;
  client: McpClient;
}

/**
 * Connect to a stdio MCP server, list its tools and register them into the
 * host under the same Tool abstraction used by built-ins and plugins. Tools
 * land as `mcp__<server>__<tool>` so two servers cannot collide, and an
 * already-registered name is never shadowed (design §9.3).
 */
export async function loadMcpServer(host: PluginHost, spec: McpServerSpec): Promise<LoadedMcpServer> {
  assertMcpServerName(spec.name);
  if (spec.command.length === 0) {
    throw new McpConfigError(`MCP server "${spec.name}" needs a command`);
  }
  const secrets = Object.values(spec.env ?? {});
  const transport = new StdioMcpTransport(spec.command, spec.args ?? [], spec.env);
  const client = new McpClient(transport);
  try {
    const init = await client.connect();
    const tools = await client.listTools();
    let toolCount = registerMcpTools(host, tools, client, spec.name, secrets);
    // Resources and prompts are only surfaced when the server advertises the
    // matching capability, so an unsupported method never becomes a tool the
    // model could call into a protocol error.
    if (init.capabilities.resources) toolCount += registerMcpResources(host, client, spec.name, secrets);
    if (init.capabilities.prompts) toolCount += registerMcpPrompts(host, client, spec.name, secrets);
    return { name: spec.name, serverInfo: init.serverInfo, toolCount, client };
  } catch (err) {
    // A half-started server must not outlive the failure, and its message may
    // quote the environment it was given.
    await client.close().catch(() => {});
    throw new Error(redactSecrets(err instanceof Error ? err.message : String(err), secrets));
  }
}

/**
 * Connect a set of servers into one host. A server that fails to start is
 * reported on stderr and skipped: the session stays usable without it, and the
 * reason never travels as an update, an error or model context (design §7.5).
 */
export async function connectMcpServers(
  host: PluginHost,
  specs: readonly McpServerSpec[],
): Promise<McpClient[]> {
  const clients: McpClient[] = [];
  for (const spec of specs) {
    try {
      clients.push((await loadMcpServer(host, spec)).client);
    } catch (err) {
      process.stderr.write(`[mcp] ${spec.name} failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return clients;
}

/** Close the children a session started; one that is already gone is not an error. */
export async function closeMcpServers(clients: readonly McpClient[]): Promise<void> {
  for (const client of clients) {
    try {
      await client.close();
    } catch {
      // Closing is cleanup; a server that already exited must not fail the run.
    }
  }
}
