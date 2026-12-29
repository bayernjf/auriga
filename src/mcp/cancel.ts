/**
 * Shared helpers for caller-initiated MCP request cancellation. A caller's
 * AbortSignal is turned into a best-effort `notifications/cancelled` and an
 * AbortError so the transport behaves the same as it does on timeout.
 */

export function abortReasonText(reason: unknown): string {
  if (typeof reason === "string" && reason.trim().length > 0) return reason;
  if (reason instanceof Error && reason.message.length > 0) return reason.message;
  return "request aborted";
}

export function mcpAbortError(transport: string, method: string): Error {
  const error = new Error(`MCP ${transport} request "${method}" aborted`);
  error.name = "AbortError";
  return error;
}