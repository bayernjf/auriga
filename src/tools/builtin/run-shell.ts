import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { backendForContext } from "../../execution/index.js";

export const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
export const MAX_SHELL_TIMEOUT_MS = 600_000;

export const runShellTool: Tool = {
  name: "run_shell",
  description: `Run a shell command in the working directory. Default timeout is ${DEFAULT_SHELL_TIMEOUT_MS / 1000}s; pass timeoutMs (up to ${MAX_SHELL_TIMEOUT_MS / 1000}s) explicitly for full test suites or builds.`,
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute." },
      timeoutMs: {
        type: "integer",
        description: `Optional timeout in milliseconds (default ${DEFAULT_SHELL_TIMEOUT_MS}, max ${MAX_SHELL_TIMEOUT_MS}).`,
        minimum: 1,
        maximum: MAX_SHELL_TIMEOUT_MS,
      },
    },
    required: ["command"],
  },
  dangerLevel: 3,
  // Owns per-call timeoutMs (default 30s, max 600s); opt out of executor guard.
  timeoutMs: 0,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { command, timeoutMs: requestedTimeout } = input as { command?: unknown; timeoutMs?: unknown };
    if (typeof command !== "string") {
      return { ok: false, output: "", truncated: false, error: "command must be a string" };
    }
    const timeoutMs = requestedTimeout ?? DEFAULT_SHELL_TIMEOUT_MS;
    if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_SHELL_TIMEOUT_MS) {
      return {
        ok: false,
        output: "",
        truncated: false,
        error: `timeoutMs must be an integer between 1 and ${MAX_SHELL_TIMEOUT_MS}`,
      };
    }
    if (ctx.signal?.aborted) {
      return { ok: false, output: "", truncated: false, error: "aborted by user" };
    }

    const backend = backendForContext(ctx);
    if (!backend.capabilities.exec) {
      return {
        ok: false,
        output: "",
        truncated: false,
        error: backend.capabilities.unavailableReason ?? `execution backend "${backend.id}" does not support exec`,
      };
    }
    const result = await backend.exec({
      command,
      cwd: ctx.cwd,
      timeoutMs,
      label: "command",
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
    });
    const toolResult: ToolResult = {
      ok: result.ok,
      output: result.output,
      truncated: result.truncated,
    };
    if (result.error !== undefined) {
      toolResult.error =
        requestedTimeout === undefined && result.error.includes("timed out after")
          ? `${result.error} (hit the default timeoutMs=${DEFAULT_SHELL_TIMEOUT_MS}; re-run with an explicit larger timeoutMs such as 180000 (max ${MAX_SHELL_TIMEOUT_MS}) for long test suites/builds, or run targeted test files first)`
          : result.error;
    }
    return toolResult;
  },
};
