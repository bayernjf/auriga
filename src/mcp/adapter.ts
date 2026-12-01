import type { Tool, ToolResult } from "../types.js";
import type { PluginHost } from "../plugin/types.js";
import type { McpClient } from "./client.js";
import type { McpCallToolResult, McpTool } from "./types.js";

/**
 * Adapt an MCP tool (advertised by tools/list) into an auriga Tool. The
 * inputSchema is already a JSON Schema, so it passes through unchanged
 * (ADR-0006 — same shape, no private dialect).
 */
export function mcpToolToAurigaTool(mcpTool: McpTool, client: McpClient): Tool {
  return {
    name: mcpTool.name,
    description: mcpTool.description ?? "",
    inputSchema: mcpTool.inputSchema,
    async execute(input: unknown): Promise<ToolResult> {
      try {
        const result = await client.callTool(mcpTool.name, input);
        return mcpResultToToolResult(result);
      } catch (e) {
        return { ok: false, output: "", truncated: false, error: (e as Error).message };
      }
    },
  };
}

/** Convert an MCP tools/call result into an auriga ToolResult. */
export function mcpResultToToolResult(result: McpCallToolResult): ToolResult {
  const output = result.content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("");
  if (result.isError) {
    return { ok: false, output, truncated: false, error: output };
  }
  return { ok: true, output, truncated: false };
}

/** Register every listed MCP tool into the host under its own name. */
export function registerMcpTools(host: PluginHost, tools: McpTool[], client: McpClient): void {
  for (const tool of tools) {
    host.registerTool(mcpToolToAurigaTool(tool, client));
  }
}
