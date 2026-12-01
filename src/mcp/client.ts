import type { McpCallToolResult, McpServerInfo, McpTool } from "./types.js";
import type { McpTransport } from "./stdio.js";

/** MCP protocol version pinned by this client (M1 fixed; negotiation deferred). */
const PROTOCOL_VERSION = "2024-11-05";

/**
 * MCP client over a transport, covering the tools subset only:
 * initialize handshake, tools/list, tools/call.
 */
export class McpClient {
  private transport: McpTransport;

  constructor(transport: McpTransport) {
    this.transport = transport;
  }

  async connect(): Promise<McpServerInfo> {
    await this.transport.start();
    const result = await this.transport.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "auriga", version: "0.1.0" },
    });
    const info = (result as { serverInfo?: McpServerInfo } | undefined)?.serverInfo;
    if (!info) throw new Error("MCP initialize response missing serverInfo");
    this.transport.notify("notifications/initialized");
    return info;
  }

  async listTools(): Promise<McpTool[]> {
    const result = await this.transport.request("tools/list");
    const tools = (result as { tools?: McpTool[] } | undefined)?.tools;
    if (!Array.isArray(tools)) throw new Error("MCP tools/list response missing tools array");
    return tools;
  }

  async callTool(name: string, args: unknown): Promise<McpCallToolResult> {
    const result = await this.transport.request("tools/call", { name, arguments: args });
    return result as McpCallToolResult;
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}
