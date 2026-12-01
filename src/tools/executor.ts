import type { Permission, ToolCall, ToolContext, ToolResult } from "../types.js";
import type { ToolRegistry } from "./registry.js";

export interface ToolExecutor {
  run(call: ToolCall, ctx: ToolContext): Promise<ToolResult>;
}

/**
 * M1 executor: looks up the tool, runs it, then applies output truncation
 * (ADR-0004). Tools return raw output; truncation is applied uniformly here.
 * When a Permission is set (M4, architecture §2.7), it is consulted first and a
 * denial fails closed without invoking the tool.
 */
export class DefaultToolExecutor implements ToolExecutor {
  private registry: ToolRegistry;
  private maxOutputTokens: number;
  private permission: Permission | undefined;

  constructor(registry: ToolRegistry, maxOutputTokens: number, permission?: Permission) {
    this.registry = registry;
    this.maxOutputTokens = maxOutputTokens;
    this.permission = permission;
  }

  async run(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const tool = this.registry.get(call.name);
    if (!tool) {
      return { ok: false, output: "", truncated: false, error: `unknown tool: ${call.name}` };
    }
    if (this.permission) {
      const decision = await this.permission.check(tool, call, ctx);
      if (!decision.allowed) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: decision.reason ?? `tool "${call.name}" denied by permission`,
        };
      }
    }
    const raw = await tool.execute(call.arguments, ctx);
    const { output, truncated } = truncateOutput(raw.output, this.maxOutputTokens);
    const result: ToolResult = { ok: raw.ok, output, truncated: raw.truncated || truncated };
    if (raw.error !== undefined) {
      result.error = raw.error;
    }
    return result;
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
