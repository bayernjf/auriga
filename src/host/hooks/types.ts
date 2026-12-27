import type { Termination, Tool, ToolCall, ToolResult } from "../../types.js";

/** Claude Code event names; kept verbatim so hosts can reuse their scripts. */
export type HookEventName =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PermissionRequest"
  | "Stop";

export interface HookCommand {
  type: "command";
  command: string;
  /** Seconds; defaults to 60. */
  timeout?: number;
}

export interface HookMatcher {
  /** Regex matched against a tool name, or startup/resume for SessionStart. */
  matcher?: string;
  hooks: HookCommand[];
}

export type HookSettings = Partial<Record<HookEventName, HookMatcher[]>>;

/** One decision from a hook command. `block` is for Stop/UserPromptSubmit. */
export interface HookDecision {
  decision?: "allow" | "deny" | "block";
  reason?: string;
}

export interface HookSessionInfo {
  sessionId: string;
  transcriptPath: string;
  cwd: string;
  permissionMode: string;
}

export interface PromptHookResult {
  block?: boolean;
  reason?: string;
}

/**
 * Host-layer lifecycle interface. It is deliberately separate from plugin
 * `Hook`: plugins get run/turn hooks, while these events need tool and
 * permission context that only the executor has.
 */
export interface HostHooks {
  sessionStart?(info: HookSessionInfo & { resumed: boolean }): Promise<void>;
  userPromptSubmit?(info: HookSessionInfo, prompt: string): Promise<PromptHookResult | void>;
  preToolUse?(info: HookSessionInfo, tool: Tool, call: ToolCall): Promise<HookDecision | void>;
  postToolUse?(
    info: HookSessionInfo,
    tool: Tool,
    call: ToolCall,
    result: ToolResult,
  ): Promise<void>;
  permissionRequest?(
    info: HookSessionInfo,
    tool: Tool,
    call: ToolCall,
    reason: string,
  ): Promise<HookDecision | void>;
  stop?(info: HookSessionInfo, term: Termination, stopHookActive?: boolean): Promise<PromptHookResult | void>;
}

/** Mutable session fields shared by the CLI and ACP assembly. */
export interface HostHooksState {
  sessionId: string;
  transcriptPath: string;
  permissionMode: string;
}
