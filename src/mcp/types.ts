/**
 * MCP (Model Context Protocol) JSON-RPC message types — tools subset.
 * auriga is an MCP *client* (downward, tools), not a server (ADR-0006).
 */

export type JsonRpcId = string | number;

export interface McpRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface McpResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

/** Inbound messages from the server: a response or a notification. */
export type McpIncoming = McpResponse | McpNotification;

/** Server metadata returned by initialize. */
export interface McpServerInfo {
  name: string;
  version: string;
}

/** A tool as advertised by tools/list; inputSchema is a JSON Schema (ADR-0006). */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema: object;
}

/** A single entry in a tools/call result; M1 handles text, ignores others. */
export interface McpContentItem {
  type: string;
  text?: string;
}

export interface McpCallToolResult {
  content: McpContentItem[];
  isError?: boolean;
}
