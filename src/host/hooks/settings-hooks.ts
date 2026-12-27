import type { Termination, Tool, ToolCall, ToolResult } from "../../types.js";
import { HookRunner, type HookRunnerOptions } from "./runner.js";
import type {
  HookDecision,
  HookSettings,
  HostHooks,
  HostHooksState,
  PromptHookResult,
} from "./types.js";

export interface SettingsHooksOptions extends Omit<HookRunnerOptions, "sessionId" | "transcriptPath" | "permissionMode"> {
  state?: Partial<HostHooksState>;
}

/**
 * The six host events backed by `~/.auriga/settings.json`. Session identity is
 * mutable because the CLI creates the run log after assembling the runtime;
 * the runner reads it at event time, not at construction time.
 */
export class SettingsHooks implements HostHooks {
  private readonly runner: HookRunner;
  private state: HostHooksState;

  constructor(settings: HookSettings, options: SettingsHooksOptions) {
    this.state = {
      sessionId: options.state?.sessionId ?? "unknown",
      transcriptPath: options.state?.transcriptPath ?? "",
      permissionMode: options.state?.permissionMode ?? "default",
    };
    this.runner = new HookRunner(settings, {
      cwd: options.cwd,
      ...(options.env ? { env: options.env } : {}),
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
      ...(options.defaultTimeoutSeconds !== undefined
        ? { defaultTimeoutSeconds: options.defaultTimeoutSeconds }
        : {}),
      sessionId: this.state.sessionId,
      transcriptPath: this.state.transcriptPath,
      permissionMode: this.state.permissionMode,
    });
  }

  /** Point subsequent events at the real run log and session id. */
  setSession(state: Partial<HostHooksState>): void {
    this.state = { ...this.state, ...state };
    this.runner.setSession({
      ...(state.sessionId !== undefined ? { sessionId: state.sessionId } : {}),
      ...(state.transcriptPath !== undefined ? { transcriptPath: state.transcriptPath } : {}),
      ...(state.permissionMode !== undefined ? { permissionMode: state.permissionMode } : {}),
    });
  }

  async sessionStart(info: { resumed: boolean }): Promise<void> {
    await this.runner.run(
      "SessionStart",
      { source: info.resumed ? "resume" : "startup" },
      info.resumed ? "resume" : "startup",
    );
  }

  async userPromptSubmit(_info: unknown, prompt: string): Promise<PromptHookResult> {
    const decision = await this.runner.run("UserPromptSubmit", { prompt });
    return { ...(decision.decision === "block" ? { block: true } : {}), ...(decision.reason ? { reason: decision.reason } : {}) };
  }

  async preToolUse(_info: unknown, tool: Tool, call: ToolCall): Promise<HookDecision> {
    return this.runner.run(
      "PreToolUse",
      { tool_name: tool.name, tool_input: call.arguments, tool_use_id: call.id },
      tool.name,
    );
  }

  async postToolUse(_info: unknown, tool: Tool, call: ToolCall, result: ToolResult): Promise<void> {
    await this.runner.run(
      "PostToolUse",
      {
        tool_name: tool.name,
        tool_input: call.arguments,
        tool_use_id: call.id,
        tool_response: result,
      },
      tool.name,
    );
  }

  async permissionRequest(_info: unknown, tool: Tool, call: ToolCall, reason: string): Promise<HookDecision> {
    return this.runner.run(
      "PermissionRequest",
      { tool_name: tool.name, tool_input: call.arguments, tool_use_id: call.id, reason },
      tool.name,
    );
  }

  async stop(_info: unknown, term: Termination, stopHookActive = false): Promise<PromptHookResult> {
    const decision = await this.runner.run("Stop", {
      stop_hook_active: stopHookActive,
      termination: term.reason,
    });
    return { ...(decision.decision === "block" ? { block: true } : {}), ...(decision.reason ? { reason: decision.reason } : {}) };
  }
}
