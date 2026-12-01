import type { PluginHost } from "../plugin/types.js";
import { McpClient } from "./client.js";
import { StdioMcpTransport } from "./stdio.js";
import { registerMcpTools } from "./adapter.js";
import type { McpServerInfo } from "./types.js";

/** Result of loading one stdio MCP server into a host. */
export interface LoadedMcpServer {
  serverInfo: McpServerInfo;
  toolCount: number;
  client: McpClient;
}

/**
 * Connect to a stdio MCP server, list its tools and register them into the
 * host under the same Tool abstraction used by built-ins and plugins.
 */
export async function loadMcpServer(
  host: PluginHost,
  command: string,
  args: string[] = [],
): Promise<LoadedMcpServer> {
  const transport = new StdioMcpTransport(command, args);
  const client = new McpClient(transport);
  const serverInfo = await client.connect();
  const tools = await client.listTools();
  registerMcpTools(host, tools, client);
  return { serverInfo, toolCount: tools.length, client };
}
