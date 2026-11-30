// Core protocol types shared across the harness (M1-1).

export type Role = "system" | "user" | "assistant" | "tool";

export interface Message {
  role: Role;
  content: string;
  /** Assistant messages may carry tool calls. Array shape reserves parallel execution (ADR-0002). */
  toolCalls?: ToolCall[];
  /** Tool-role messages link back to the originating call id. */
  toolCallId?: string;
  /** OpenAI-compatible finish_reason; "length" means the model output was truncated (Pi-style guard). */
  finishReason?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  output: string;
  /** Whether the output was truncated (ADR-0004). */
  truncated: boolean;
  error?: string;
  /** Effect id linking intent → settled (M3-3); assigned by the loop. */
  effectId?: string;
}

export type TerminationReason = "completed" | "max_turns" | "loop_detected" | "error";

export interface Termination {
  reason: TerminationReason;
  turns: number;
  lastOutput: string;
  artifactPath?: string;
}

export interface ToolContext {
  cwd: string;
}

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema, aligned with MCP tool definitions (ADR-0006). */
  inputSchema: object;
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}
