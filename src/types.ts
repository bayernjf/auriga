// Core protocol types shared across the harness (M1-1).

import type { ContractSpec } from "./tools/contract.js";
import type { SandboxOptions } from "./tools/sandbox.js";
import type { ExecutionBackend } from "./execution/types.js";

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

export type TerminationReason = "completed" | "max_turns" | "loop_detected" | "error" | "aborted";

/** Token accounting reported by the provider; absent when unsupported. */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Provider-reported cache hits (`prompt_tokens_details.cached_tokens`). */
  cacheReadTokens?: number;
  /** Provider-reported reasoning tokens (`completion_tokens_details.reasoning_tokens`). */
  reasoningTokens?: number;
}

export interface Termination {
  reason: TerminationReason;
  turns: number;
  lastOutput: string;
  artifactPath?: string;
  /** Token totals across the run, when the provider reported usage. */
  usage?: TokenUsage;
}

export interface ToolContext {
  cwd: string;
  /** Set by the loop so long-running tools can stop on Ctrl+C twice. */
  signal?: AbortSignal;
  /** Session id of the run; memory_note records it as provenance. */
  sessionId?: string;
  /** Current turn of the run (1-based), set by the loop before each tool call. */
  turn?: number;
  /** True while a human-reviewed plan is still being drafted. */
  planMode?: boolean;
  /** Plan session id, when plan tooling is active. */
  planSessionId?: string;
  /** Opt-in workspace sandbox for run_shell (design 16 §4). */
  sandbox?: SandboxOptions;
  /** Execution backend for tools (AU-91); defaults to a local backend for cwd. */
  backend?: ExecutionBackend;
}

/**
 * Danger level of a tool (architecture §2.7). Higher = more dangerous, and each
 * level is a superset of the one below:
 *   D0 read-only · D1 workspace-write (cwd) · D2 system-write (outside cwd) · D3 command-exec
 */
export type DangerLevel = 0 | 1 | 2 | 3;

/** The default when a tool does not declare one: treat as most dangerous (fail-closed). */
export const MAX_DANGER_LEVEL: DangerLevel = 3;

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema, aligned with MCP tool definitions (ADR-0006). */
  inputSchema: object;
  /** Tool-declared danger level; missing means D3 (fail-closed). */
  dangerLevel?: DangerLevel;
  /**
   * Optional shape the output must satisfy. The executor checks it after
   * `execute` and before truncation, so a malformed result fails at the
   * boundary instead of reaching the loop (or the next agent) as garbage.
   */
  outputContract?: ContractSpec;
  /**
   * Optional executor-level wall-clock timeout in milliseconds. A positive
   * value overrides the executor default; `0` means the tool manages its own
   * timeout and the executor must not impose one. Missing uses the executor
   * default.
   */
  /**
   * When true, the loop only offers this tool schema to the model while
   * `getPlanMode()` is true; execution is still guarded by the tool itself.
   */
  requiresPlanMode?: boolean;
  timeoutMs?: number;
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

/** Decision from a Permission check; allowed=false carries a reason. */
export interface PermissionDecision {
  allowed: boolean;
  reason?: string;
}

/** Executed before a tool call to allow or block it (architecture §2.7, M4). */
export interface Permission {
  check(tool: Tool, call: ToolCall, ctx: ToolContext): PermissionDecision | Promise<PermissionDecision>;
}
