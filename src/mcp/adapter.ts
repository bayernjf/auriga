import type { Tool, ToolResult } from "../types.js";
import type { PluginHost } from "../plugin/types.js";
import type { McpClient } from "./client.js";
import { redactSecrets } from "./redact.js";
import type { McpCallToolResult, McpTool } from "./types.js";

/**
 * Adapt an MCP tool (advertised by tools/list) into an auriga Tool. The
 * inputSchema is already a JSON Schema, so it passes through unchanged
 * (ADR-0006 — same shape, no private dialect).
 */
export function mcpToolToAurigaTool(
  mcpTool: McpTool,
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): Tool {
  return {
    name: mcpToolName(serverName, mcpTool.name),
    // The server name leads, so a client can tell where a tool came from.
    description: mcpTool.description ? `${serverName}: ${mcpTool.description}` : serverName,
    inputSchema: mcpTool.inputSchema,
    async execute(input: unknown): Promise<ToolResult> {
      try {
        return scrub(mcpResultToToolResult(await client.callTool(mcpTool.name, input)), secrets);
      } catch (e) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: redactSecrets((e as Error).message, secrets),
        };
      }
    },
  };
}

/** The registered name of an MCP tool: namespaced, so servers cannot collide. */
export function mcpToolName(serverName: string, toolName: string): string {
  return `mcp__${serverName}__${toolName}`;
}

/** Tool output reaches the model, so a server that echoes its credentials is scrubbed here. */
function scrub(result: ToolResult, secrets: readonly string[]): ToolResult {
  if (secrets.length === 0) return result;
  return {
    ...result,
    output: redactSecrets(result.output, secrets),
    ...(result.error !== undefined ? { error: redactSecrets(result.error, secrets) } : {}),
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

/** Register every listed MCP tool; returns how many were actually added. */
export function registerMcpTools(
  host: PluginHost,
  tools: McpTool[],
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): number {
  let registered = 0;
  for (const tool of tools) {
    // A built-in keeps its name: an MCP tool never shadows what is already there.
    if (host.hasTool?.(mcpToolName(serverName, tool.name))) continue;
    host.registerTool(mcpToolToAurigaTool(tool, client, serverName, secrets));
    registered += 1;
  }
  return registered;
}
