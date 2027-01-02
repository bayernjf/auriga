/**
 * MCP (Model Context Protocol) JSON-RPC message types — tools subset.
 * auriga is an MCP *client* (downward, tools), not a server (ADR-0006).
 */

export type JsonRpcId = string | number;

/** Per-request options shared by every MCP transport. */
export interface McpRequestOptions {
  /** Abort the request and send `notifications/cancelled` best-effort. */
  signal?: AbortSignal;
}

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

export type McpNotificationHandler = (notification: McpNotification) => void;

export interface McpRoot {
  uri: string;
  name?: string;
}

export interface McpServerRequest {
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export type McpServerResponse =
  | { result: unknown }
  | { error: { code: number; message: string } };

export interface McpServerRequestContext {
  /** Aborted when the peer sends notifications/cancelled for this request. */
  signal: AbortSignal;
}

export type McpServerRequestHandler = (
  request: McpServerRequest,
  context: McpServerRequestContext,
) => McpServerResponse | Promise<McpServerResponse>;

/** One text content block in an MCP sampling message (2025-06-18 typings). */
export interface McpSamplingTextBlock {
  type: "text";
  text: string;
}

/** One message a server asks the client's model to continue in `sampling/createMessage`. */
export interface McpSamplingMessage {
  role: "user" | "assistant";
  content: McpSamplingTextBlock | McpSamplingTextBlock[];
}

/** Validated `sampling/createMessage` parameters passed to a host handler. */
export interface McpSamplingRequest {
  messages: McpSamplingMessage[];
  maxTokens: number;
  systemPrompt?: string;
  modelPreferences?: unknown;
  includeContext?: string;
  temperature?: number;
  stopSequences?: string[];
  metadata?: unknown;
}

/** Result a host returns for `sampling/createMessage`. */
export interface McpSamplingResult {
  role: "assistant";
  content: McpSamplingTextBlock;
  model: string;
  stopReason?: string;
}

/** Host callback for server-initiated/MRTR sampling requests (opt-in). */
export type McpSamplingHandler = (
  request: McpSamplingRequest,
  context: McpServerRequestContext,
) => McpSamplingResult | Promise<McpSamplingResult>;

/** Inbound messages from the server: a response or a notification. */
export type McpIncoming = McpResponse | McpNotification;

/** Server metadata returned by initialize. */
export interface McpServerInfo {
  name: string;
  version: string;
}

/**
 * Capabilities a server advertises in initialize. Only the keys that gate
 * auriga's client behaviour are typed; the rest pass through untouched.
 */
export interface McpServerCapabilities {
  tools?: unknown;
  resources?: unknown;
  prompts?: unknown;
  completions?: unknown;
  [key: string]: unknown;
}

/** The full initialize result, which is what version negotiation keys off. */
export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: McpServerCapabilities;
  serverInfo: McpServerInfo;
  instructions?: string;
}

/** A tool as advertised by tools/list; inputSchema is a JSON Schema (ADR-0006). */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema: object;
  /** JSON Schema for `structuredContent` returned by this tool (2025-06-18). */
  outputSchema?: object;
}

/** A single entry in a tools/call result; text entries become the model-facing output. */
export interface McpContentItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface McpCallToolResult {
  content: McpContentItem[];
  /** JSON object result introduced by MCP 2025-06-18. */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** A resource as advertised by resources/list. */
export interface McpResource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

/** A parameterized resource advertised by resources/templates/list. */
export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

/** One entry in a resources/read result: text, or a base64 blob. */
export interface McpResourceContent {
  uri?: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

/** One argument a prompt declares; prompts/get accepts it by name. */
export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

/** A prompt template as advertised by prompts/list. */
export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

/** One rendered message in a prompts/get result. */
export interface McpPromptMessage {
  role: "user" | "assistant";
  content: unknown;
}

export interface McpGetPromptResult {
  description?: string;
  messages: McpPromptMessage[];
}

/** Reference to the prompt or resource template whose argument is being completed. */
export type McpCompletionReference =
  | { type: "ref/prompt"; name: string }
  | { type: "ref/resource"; uri: string };

export interface McpCompletionArgument {
  name: string;
  value: string;
}

/** Result of completion/complete: ranked suggestions with optional totals. */
export interface McpCompletionResult {
  values: string[];
  total?: number;
  hasMore?: boolean;
}
