import type { Permission, Tool, ToolCall, ToolContext, ToolResult } from "../types.js";
import type { HostHooks } from "../host/hooks/types.js";
import type { ToolRegistry } from "./registry.js";
import { SCHEMA_VIOLATION, describeContractFailure, validateContract } from "./contract.js";

export interface ToolExecutor {
  run(call: ToolCall, ctx: ToolContext): Promise<ToolResult>;
}

/** Default wall-clock cap for tools that do not manage their own timeout. */
export const DEFAULT_TOOL_TIMEOUT_MS = 120_000;

/**
 * M1 executor: looks up the tool, runs it, then applies output truncation
 * (ADR-0004). Tools return raw output; truncation is applied uniformly here.
 * When a Permission is set (M4, architecture §2.7), it is consulted first and a
 * denial fails closed without invoking the tool.
 *
 * Tool execution is bounded by `tool.timeoutMs` or, when the tool does not
 * declare one, the executor's `toolTimeoutMs` (default 120s). A timeout returns
 * a failed ToolResult and aborts the signal handed to the tool, so a hung
 * plugin or custom tool cannot stall the loop forever. `0` opts a tool (or the
 * executor default) out of this guard; built-ins that own a per-call timeout
 * use `timeoutMs: 0`.
 */
export class DefaultToolExecutor implements ToolExecutor {
  private registry: ToolRegistry;
  private maxOutputTokens: number;
  private permission: Permission | undefined;
  private hostHooks: HostHooks | undefined;
  private toolTimeoutMs: number;

  constructor(
    registry: ToolRegistry,
    maxOutputTokens: number,
    permission?: Permission,
    hostHooks?: HostHooks,
    toolTimeoutMs: number = DEFAULT_TOOL_TIMEOUT_MS,
  ) {
    if (!Number.isInteger(toolTimeoutMs) || toolTimeoutMs < 0) {
      throw new RangeError("toolTimeoutMs must be a non-negative integer");
    }
    this.registry = registry;
    this.maxOutputTokens = maxOutputTokens;
    this.permission = permission;
    this.hostHooks = hostHooks;
    this.toolTimeoutMs = toolTimeoutMs;
  }

  async run(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const tool = this.registry.get(call.name);
    if (!tool) {
      return { ok: false, output: "", truncated: false, error: `unknown tool: ${call.name}` };
    }

    const hookInfo = { sessionId: "", transcriptPath: "", cwd: ctx.cwd, permissionMode: "default" };
    const pre = await this.hostHooks?.preToolUse?.(hookInfo, tool, call);
    if (pre?.decision === "deny") {
      return {
        ok: false,
        output: "",
        truncated: false,
        error: pre.reason ?? `tool "${call.name}" denied by PreToolUse hook`,
      };
    }

    // A PreToolUse allow is an explicit user-level decision and skips the
    // danger-level gate; without one the normal permission chain applies.
    if (this.permission && pre?.decision !== "allow") {
      const decision = await this.permission.check(tool, call, ctx);
      if (!decision.allowed) {
        const requested = await this.hostHooks?.permissionRequest?.(
          hookInfo,
          tool,
          call,
          decision.reason ?? "permission denied",
        );
        if (requested?.decision === "allow") {
          // The hook is the approval surface; fall through to execution.
        } else if (requested?.decision === "deny") {
          return {
            ok: false,
            output: "",
            truncated: false,
            error: requested.reason ?? decision.reason ?? `tool "${call.name}" denied by permission hook`,
          };
        } else {
          return {
            ok: false,
            output: "",
            truncated: false,
            error: decision.reason ?? `tool "${call.name}" denied by permission`,
          };
        }
      }
    }

    const raw = await this.executeTool(tool, call, ctx);

    // Contract check runs on the untruncated output: truncation cuts the middle
    // out of a string, which would turn a valid JSON payload into an invalid
    // one and report a violation that the tool never caused. A tool that
    // already failed has no output worth validating.
    if (raw.ok && tool.outputContract) {
      const verdict = validateContract(tool.outputContract, raw.output);
      if (!verdict.ok) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: `${SCHEMA_VIOLATION}: ${describeContractFailure(verdict)}`,
        };
      }
    }

    const { output, truncated } = truncateOutput(raw.output, this.maxOutputTokens);
    const result: ToolResult = { ok: raw.ok, output, truncated: raw.truncated || truncated };
    if (raw.error !== undefined) {
      result.error = raw.error;
    }
    await this.hostHooks?.postToolUse?.(hookInfo, tool, call, result);
    return result;
  }

  private async executeTool(tool: Tool, call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const timeoutMs = tool.timeoutMs ?? this.toolTimeoutMs;
    if (timeoutMs <= 0) {
      return tool.execute(call.arguments, ctx);
    }

    const timeoutError = new Error(`tool "${call.name}" timed out after ${timeoutMs}ms`);
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(ctx.signal?.reason);
    if (ctx.signal) {
      if (ctx.signal.aborted) controller.abort(ctx.signal.reason);
      else ctx.signal.addEventListener("abort", onAbort, { once: true });
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Reject first so the timeout wins even if aborting releases the tool
        // synchronously; aborting afterwards asks the tool to stop its work.
        reject(timeoutError);
        controller.abort(timeoutError);
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      return await Promise.race([
        tool.execute(call.arguments, { ...ctx, signal: controller.signal }),
        timedOut,
      ]);
    } catch (err) {
      if (err === timeoutError) {
        return { ok: false, output: "", truncated: false, error: timeoutError.message };
      }
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      ctx.signal?.removeEventListener("abort", onAbort);
    }
  }
}

/**
 * Approximate-token truncation: keep head + tail, drop the middle, mark it.
 * No tokenizer in M1; ~4 chars per token is a conservative heuristic.
 */
export function truncateOutput(text: string, maxTokens: number): { output: string; truncated: boolean } {
  const maxChars = Math.max(0, maxTokens) * 4;
  if (text.length <= maxChars) {
    return { output: text, truncated: false };
  }
  const head = Math.ceil(maxChars * 0.6);
  const tail = Math.floor(maxChars * 0.2);
  const omitted = text.length - head - tail;
  const output = `${text.slice(0, head)}\n...[truncated: ${omitted} chars omitted]...\n${text.slice(-tail)}`;
  return { output, truncated: true };
}
