import { resolve } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import type {
  ContentBlock,
  StopReason,
  ToolCall as AcpToolCall,
  ToolCallContent,
  ToolCallUpdate,
  ToolKind,
} from "@agentclientprotocol/sdk";
import type { Termination, ToolCall, ToolResult } from "../../types.js";

/** Output cap for a tool result carried to the client. */
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024;

const READ_TOOLS = new Set(["read_file", "read_dir", "read_skill", "read_memory"]);

/**
 * Content blocks become one prompt. Only `text` and `resource_link` are
 * declared in the handshake; anything else is a parameter error rather than a
 * silently dropped instruction.
 */
export function promptTextFrom(blocks: ContentBlock[]): string {
  return blocks.map(blockText).join("\n\n");
}

function blockText(block: ContentBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "resource_link") {
    const description = block.description ?? block.title ?? "";
    return `<resource name="${block.name}" uri="${block.uri}">${description}</resource>`;
  }
  throw RequestError.invalidParams(
    { blockType: block.type },
    `prompt content block "${block.type}" is not supported (text and resource_link are)`,
  );
}

export function toolKindFor(name: string): ToolKind {
  if (READ_TOOLS.has(name)) return "read";
  if (name === "write_file") return "edit";
  if (name === "run_shell") return "execute";
  return "other";
}

export function toolTitleFor(call: ToolCall): string {
  if (call.name === "run_shell" && typeof call.arguments.command === "string") {
    return call.arguments.command.slice(0, 120);
  }
  if (typeof call.arguments.path === "string") return call.arguments.path;
  return `${call.name}(${JSON.stringify(call.arguments)})`;
}

/**
 * Paths the client is told about are absolute: the editor resolves a location
 * against the session `cwd` only when it is the agent that says so, and a
 * relative path is ambiguous once the file is opened from somewhere else.
 * `title` and `rawInput` stay as the model wrote them.
 */
export function toolLocationsFor(call: ToolCall, cwd?: string): Array<{ path: string }> | undefined {
  const path = call.arguments.path;
  return typeof path === "string" ? [{ path: absolutePath(path, cwd) }] : undefined;
}

function absolutePath(path: string, cwd: string | undefined): string {
  return cwd === undefined ? path : resolve(cwd, path);
}

export function toolCallFor(call: ToolCall, cwd?: string): AcpToolCall {
  const locations = toolLocationsFor(call, cwd);
  return {
    toolCallId: call.id,
    title: toolTitleFor(call),
    name: call.name,
    kind: toolKindFor(call.name),
    status: "in_progress",
    rawInput: call.arguments,
    ...(locations ? { locations } : {}),
  };
}

/**
 * What the client learns when a tool settles. A failed call carries the error
 * text; `write_file` carries a diff against the content captured before the
 * call; `run_shell` carries its output; read tools carry nothing, since their
 * result is already in the model's context and the locations came with the
 * `tool_call`.
 */
export function toolCallUpdateFor(
  call: ToolCall,
  result: ToolResult,
  options: { previousText?: string | undefined; cwd?: string | undefined } = {},
): ToolCallUpdate {
  if (!result.ok) {
    return {
      toolCallId: call.id,
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: result.error ?? result.output } }],
    };
  }

  const content = successContentFor(call, result, options.previousText, options.cwd);
  return {
    toolCallId: call.id,
    status: "completed",
    ...(content ? { content } : {}),
  };
}

function successContentFor(
  call: ToolCall,
  result: ToolResult,
  previousText: string | undefined,
  cwd: string | undefined,
): ToolCallContent[] | undefined {
  if (call.name === "write_file" && typeof call.arguments.path === "string") {
    const newText = typeof call.arguments.content === "string" ? call.arguments.content : "";
    return [
      {
        type: "diff",
        path: absolutePath(call.arguments.path, cwd),
        oldText: previousText ?? "",
        newText,
      },
    ];
  }
  if (call.name === "run_shell") {
    return [{ type: "content", content: { type: "text", text: truncateOutput(result.output) } }];
  }
  return undefined;
}

function truncateOutput(output: string): string {
  if (Buffer.byteLength(output) <= MAX_TOOL_OUTPUT_BYTES) return output;
  const cut = Buffer.from(output).subarray(0, MAX_TOOL_OUTPUT_BYTES).toString("utf8");
  return `${cut}\n… [truncated to ${MAX_TOOL_OUTPUT_BYTES} bytes]`;
}

/**
 * A run that ended for a reason the protocol has no stop reason for is an
 * error, not a stop: the client must not read a failed run as a finished turn.
 */
export function stopReasonFor(term: Termination): StopReason {
  switch (term.reason) {
    case "completed":
      return "end_turn";
    case "max_turns":
      return "max_turn_requests";
    case "aborted":
      return "cancelled";
    default:
      throw RequestError.internalError(
        { reason: term.reason, lastOutput: term.lastOutput },
        `the run ended with "${term.reason}"`,
      );
  }
}

export function messageChunkFor(text: string, messageId: string): { sessionUpdate: string; [key: string]: unknown } {
  return {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
    messageId,
  };
}
