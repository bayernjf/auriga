import type { ModelSwitchEvent, ModelAdapter } from "../model/adapter.js";
import type { Message, TokenUsage } from "../types.js";
import type {
  McpSamplingHandler,
  McpSamplingMessage,
  McpSamplingRequest,
  McpSamplingResult,
  McpSamplingTextBlock,
} from "./types.js";

/** Invalid `sampling/createMessage` parameters (-32602). */
export class McpSamplingRequestError extends Error {
  readonly code = -32602;
  constructor(message: string) {
    super(message);
    this.name = "McpSamplingRequestError";
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function parseTextBlock(raw: unknown, where: string): McpSamplingTextBlock {
  if (!isRecord(raw) || raw.type !== "text" || typeof raw.text !== "string") {
    throw new McpSamplingRequestError(
      `${where}: only text content blocks are supported (got ${isRecord(raw) ? String(raw.type) : typeof raw})`,
    );
  }
  return { type: "text", text: raw.text };
}

/**
 * Validate `sampling/createMessage` params before a host handler or model is
 * exposed to them. Auriga has no multimodal model adapter and does not expose
 * its tools to MCP servers, so non-text content and non-empty `tools` are
 * rejected explicitly instead of being silently dropped.
 */
export function parseSamplingRequest(raw: unknown): McpSamplingRequest {
  if (!isRecord(raw)) throw new McpSamplingRequestError("sampling/createMessage params must be an object");
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    throw new McpSamplingRequestError("messages must be a non-empty array");
  }
  const messages: McpSamplingMessage[] = raw.messages.map((entry, i) => {
    const where = `messages[${i}]`;
    if (!isRecord(entry)) throw new McpSamplingRequestError(`${where} must be an object`);
    if (entry.role !== "user" && entry.role !== "assistant") {
      throw new McpSamplingRequestError(`${where}.role must be "user" or "assistant"`);
    }
    if (Array.isArray(entry.content)) {
      if (entry.content.length === 0) {
        throw new McpSamplingRequestError(`${where}.content must not be an empty array`);
      }
      return {
        role: entry.role,
        content: entry.content.map((block, j) => parseTextBlock(block, `${where}.content[${j}]`)),
      };
    }
    return { role: entry.role, content: parseTextBlock(entry.content, `${where}.content`) };
  });
  if (typeof raw.maxTokens !== "number" || !Number.isInteger(raw.maxTokens) || raw.maxTokens < 1) {
    throw new McpSamplingRequestError("maxTokens must be a positive integer");
  }
  if (raw.systemPrompt !== undefined && typeof raw.systemPrompt !== "string") {
    throw new McpSamplingRequestError("systemPrompt must be a string");
  }
  if (raw.temperature !== undefined && (typeof raw.temperature !== "number" || !Number.isFinite(raw.temperature))) {
    throw new McpSamplingRequestError("temperature must be a finite number");
  }
  if (raw.stopSequences !== undefined && (!Array.isArray(raw.stopSequences) || raw.stopSequences.some((x) => typeof x !== "string"))) {
    throw new McpSamplingRequestError("stopSequences must be an array of strings");
  }
  if (raw.modelPreferences !== undefined && !isRecord(raw.modelPreferences)) {
    throw new McpSamplingRequestError("modelPreferences must be an object");
  }
  if (raw.includeContext !== undefined && typeof raw.includeContext !== "string") {
    throw new McpSamplingRequestError("includeContext must be a string");
  }
  if (raw.metadata !== undefined && !isRecord(raw.metadata)) {
    throw new McpSamplingRequestError("metadata must be an object");
  }
  if (raw.tools !== undefined) {
    if (!Array.isArray(raw.tools)) throw new McpSamplingRequestError("tools must be an array");
    if (raw.tools.length > 0) throw new McpSamplingRequestError("sampling tools are not supported by this client");
  }
  if (raw.toolChoice !== undefined) {
    throw new McpSamplingRequestError("sampling toolChoice is not supported by this client");
  }
  return {
    messages,
    maxTokens: raw.maxTokens,
    ...(raw.systemPrompt !== undefined ? { systemPrompt: raw.systemPrompt } : {}),
    ...(raw.modelPreferences !== undefined ? { modelPreferences: raw.modelPreferences } : {}),
    ...(raw.includeContext !== undefined ? { includeContext: raw.includeContext } : {}),
    ...(raw.temperature !== undefined ? { temperature: raw.temperature } : {}),
    ...(raw.stopSequences !== undefined ? { stopSequences: raw.stopSequences as string[] } : {}),
    ...(raw.metadata !== undefined ? { metadata: raw.metadata } : {}),
  };
}

/** Validate and normalize the result a host handler returns before it goes on the wire. */
export function validateSamplingResult(result: unknown): McpSamplingResult {
  if (!isRecord(result)) throw new Error("sampling handler returned a non-object result");
  if (result.role !== "assistant") throw new Error('sampling handler result role must be "assistant"');
  const rawContent = result.content;
  if (!isRecord(rawContent) || rawContent.type !== "text" || typeof rawContent.text !== "string") {
    throw new Error("sampling handler result content must be a text block");
  }
  const content: McpSamplingTextBlock = { type: "text", text: rawContent.text };
  if (typeof result.model !== "string" || result.model.length === 0) {
    throw new Error("sampling handler result needs a non-empty model");
  }
  if (result.stopReason !== undefined && typeof result.stopReason !== "string") {
    throw new Error("sampling handler result stopReason must be a string");
  }
  return {
    role: "assistant",
    content,
    model: result.model,
    ...(result.stopReason !== undefined ? { stopReason: result.stopReason } : {}),
  };
}

function textOf(content: McpSamplingMessage["content"]): string {
  return Array.isArray(content) ? content.map((block) => block.text).join("\n") : content.text;
}

export interface ModelSamplingOptions {
  model: ModelAdapter;
  /**
   * Maximum sampling requests this handler will serve before refusing; a guard
   * against a server loop turning one tool call into unbounded model spend.
   */
  maxRequests?: number;
  /** ModelAdapter.feature label while handling sampling (default "mcp-sampling"). */
  feature?: string;
  /** Called after a model call with the provider-reported usage (when any). */
  onUsage?: (info: { model: string; usage: TokenUsage | undefined }) => void;
  /** Drain fallback audit rows produced during a sampling call. */
  onSwitchEvents?: (events: ModelSwitchEvent[]) => void;
}

/**
 * Build a host sampling handler backed by the session's model adapter. Text
 * messages and an optional system prompt are forwarded to the model without
 * any tools; the reply becomes one assistant text block. `maxTokens`,
 * `temperature` and `stopSequences` are accepted from the server but are not
 * enforced by the current model adapters (they use the session's configured
 * output cap), which is recorded as a known limitation.
 */
export function createModelSamplingHandler(options: ModelSamplingOptions): McpSamplingHandler {
  const maxRequests = options.maxRequests ?? 16;
  let served = 0;
  return async (request, context) => {
    if (context.signal.aborted) throw new Error("MCP sampling request cancelled");
    if (served >= maxRequests) {
      throw new Error(`MCP sampling request limit reached (${maxRequests} per session)`);
    }
    served += 1;
    const messages: Message[] = [];
    if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
      messages.push({ role: "system", content: request.systemPrompt });
    }
    for (const message of request.messages) {
      messages.push({ role: message.role, content: textOf(message.content) });
    }
    const previousFeature = options.model.feature;
    if (previousFeature === undefined) options.model.feature = options.feature ?? "mcp-sampling";
    try {
      const reply = await options.model.generate(messages, [], context.signal);
      const model = options.model.lastModel ?? "unknown";
      const switchEvents = options.model.drainAuditEvents?.() ?? [];
      options.onSwitchEvents?.(switchEvents);
      options.onUsage?.({ model, usage: options.model.lastUsage });
      return {
        role: "assistant",
        content: { type: "text", text: reply.content },
        model,
        stopReason: reply.finishReason === "length" ? "maxTokens" : "endTurn",
      };
    } finally {
      options.model.feature = previousFeature;
    }
  };
}
