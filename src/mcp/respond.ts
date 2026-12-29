import type { McpResponse, McpServerRequest, McpServerRequestHandler } from "./types.js";

/**
 * Turn a server-initiated JSON-RPC request into a response object. A missing
 * handler is a method-not-found error; a thrown handler error becomes an
 * internal error unless it carries a numeric JSON-RPC `code`.
 */
export async function respondToServerRequest(
  handler: McpServerRequestHandler | undefined,
  request: McpServerRequest,
): Promise<McpResponse> {
  if (!handler) {
    return {
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -32601, message: `MCP server request "${request.method}" is not supported` },
    };
  }
  try {
    const response = await handler(request);
    return { jsonrpc: "2.0", id: request.id, ...response };
  } catch (error) {
    const detailed = error as { code?: unknown; message?: unknown };
    const code = typeof detailed?.code === "number" ? detailed.code : -32603;
    const message = error instanceof Error ? error.message : String(error);
    return { jsonrpc: "2.0", id: request.id, error: { code, message } };
  }
}
