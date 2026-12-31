import type { JsonRpcId, McpNotification } from "./types.js";

/**
 * Stateless MCP revision (SEP-2567 / SEP-2575, released 2026-07-28).
 * Source: https://modelcontextprotocol.io/specification/2026-07-28/
 */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";

/** Modern revisions this client can speak. */
export const SUPPORTED_MODERN_VERSIONS: ReadonlySet<string> = new Set([MODERN_PROTOCOL_VERSION]);

export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
export const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
export const META_SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";

/** Protocol-reserved error codes allocated by the 2026-07-28 revision. */
export const MCP_ERROR_HEADER_MISMATCH = -32020;
export const MCP_ERROR_MISSING_CAPABILITY = -32021;
export const MCP_ERROR_UNSUPPORTED_VERSION = -32022;

/** Methods whose Streamable HTTP POST must also carry the `Mcp-Name` header. */
export const MCP_NAME_METHODS: ReadonlySet<string> = new Set([
  "tools/call",
  "resources/read",
  "prompts/get",
]);

/** Requests on which servers may return `resultType: "input_required"` (MRTR). */
export const MCP_MRTR_METHODS: ReadonlySet<string> = new Set([
  "tools/call",
  "resources/read",
  "prompts/get",
]);

/**
 * JSON-RPC error surfaced by an MCP peer or HTTP endpoint. Preserves `code`,
 * `data` and HTTP `status` so the client can negotiate versions and detect
 * modern-vs-legacy errors instead of matching error text.
 */
export class McpRpcError extends Error {
  constructor(
    public readonly code: number | undefined,
    message: string,
    public readonly data: unknown = undefined,
    public readonly status: number | undefined = undefined,
  ) {
    super(message);
    this.name = "McpRpcError";
  }
}

export function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Recognized modern protocol errors that identify a modern server. */
export function isModernProtocolErrorCode(code: number | undefined): boolean {
  return (
    code === MCP_ERROR_HEADER_MISMATCH ||
    code === MCP_ERROR_MISSING_CAPABILITY ||
    code === MCP_ERROR_UNSUPPORTED_VERSION
  );
}

/**
 * Build the `params` object of a 2026-07-28 request: every request carries
 * protocol version and client capabilities in `params._meta`, plus clientInfo
 * (SHOULD). Caller `_meta` entries (e.g. progressToken) survive, while protocol
 * keys are owned by the client so they cannot drift from the transport headers.
 */
export function withModernMeta(
  params: unknown,
  version: string,
  capabilities: Record<string, unknown>,
  clientInfo: { name: string; version: string },
): Record<string, unknown> {
  const base = isRecord(params) ? { ...params } : {};
  const existingMeta = isRecord(base._meta) ? base._meta : {};
  return {
    ...base,
    _meta: {
      ...existingMeta,
      [META_PROTOCOL_VERSION]: version,
      [META_CLIENT_INFO]: { ...clientInfo },
      [META_CLIENT_CAPABILITIES]: capabilities,
    },
  };
}

/**
 * Encode a value for an MCP HTTP header per Value Encoding:
 * plain header-safe ASCII is kept as-is; non-ASCII, control characters,
 * leading/trailing whitespace or the literal sentinel pattern use
 * `=?base64?...?=` over UTF-8 bytes.
 */
export function encodeMcpHeaderValue(value: string): string {
  if (isHeaderSafeAscii(value)) return value;
  return `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function isHeaderSafeAscii(value: string): boolean {
  if (value.length === 0 || value.trim() !== value) return false;
  if (value.startsWith("=?base64?") && value.endsWith("?=")) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    // 0x20 is space; allow only printable ASCII (0x20..0x7E), never HTAB/DEL/C0.
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

/** Build Streamable HTTP metadata headers for a modern request. */
export function modernHttpHeaders(method: string, params?: unknown): Record<string, string> {
  const headers: Record<string, string> = { "mcp-method": encodeMcpHeaderValue(method) };
  if (MCP_NAME_METHODS.has(method) && isRecord(params)) {
    const nameVal = typeof params.name === "string" ? params.name : params.uri;
    if (typeof nameVal === "string" && nameVal.length > 0) {
      headers["mcp-name"] = encodeMcpHeaderValue(nameVal);
    }
  }
  return headers;
}

/** Pick a mutually supported modern version, preferring `preferred` when offered. */
export function selectMutualModernVersion(
  supported: readonly string[],
  preferred: string,
): string | undefined {
  if (supported.includes(preferred) && SUPPORTED_MODERN_VERSIONS.has(preferred)) return preferred;
  for (const version of supported) {
    if (SUPPORTED_MODERN_VERSIONS.has(version)) return version;
  }
  return undefined;
}

/** Pull `data.supported` out of an UnsupportedProtocolVersionError (-32022) payload. */
export function supportedVersionsFromData(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data.supported)) return [];
  return data.supported.filter((v): v is string => typeof v === "string");
}

/** Extract `_meta["io.modelcontextprotocol/subscriptionId"]` from a notification. */
export function subscriptionIdOf(notification: McpNotification): JsonRpcId | undefined {
  const params = notification.params;
  if (!isRecord(params) || !isRecord(params._meta)) return undefined;
  const id = params._meta[META_SUBSCRIPTION_ID];
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

/** Distinct map key for numeric id `1` vs string id `"1"`. */
export function streamKeyOf(id: JsonRpcId): string {
  return `${typeof id}:${String(id)}`;
}

export interface McpListenFilter {
  toolsListChanged?: boolean;
  promptsListChanged?: boolean;
  resourcesListChanged?: boolean;
  resourceSubscriptions?: string[];
}

export function isEmptyListenFilter(filter: McpListenFilter): boolean {
  return (
    filter.toolsListChanged !== true &&
    filter.promptsListChanged !== true &&
    filter.resourcesListChanged !== true &&
    (filter.resourceSubscriptions === undefined || filter.resourceSubscriptions.length === 0)
  );
}

/** Deterministic key so identical filters never churn the listen stream. */
export function listenFilterKey(filter: McpListenFilter): string {
  return JSON.stringify({
    ...(filter.toolsListChanged === true ? { toolsListChanged: true } : {}),
    ...(filter.promptsListChanged === true ? { promptsListChanged: true } : {}),
    ...(filter.resourcesListChanged === true ? { resourcesListChanged: true } : {}),
    ...(filter.resourceSubscriptions && filter.resourceSubscriptions.length > 0
      ? { resourceSubscriptions: [...filter.resourceSubscriptions].sort() }
      : {}),
  });
}

/** Acknowledged filter carried by `notifications/subscriptions/acknowledged`. */
export function acknowledgedFilterOf(notification: McpNotification): McpListenFilter {
  const params = notification.params;
  if (!isRecord(params) || !isRecord(params.notifications)) return {};
  const raw = params.notifications;
  const out: McpListenFilter = {};
  if (raw.toolsListChanged === true) out.toolsListChanged = true;
  if (raw.promptsListChanged === true) out.promptsListChanged = true;
  if (raw.resourcesListChanged === true) out.resourcesListChanged = true;
  if (Array.isArray(raw.resourceSubscriptions)) {
    out.resourceSubscriptions = raw.resourceSubscriptions.filter((u): u is string => typeof u === "string");
  }
  return out;
}
