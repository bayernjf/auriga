import type { Message, Tool, ToolCall } from "../types.js";
import type { ModelAdapter } from "./adapter.js";

export interface OpenAIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Chat endpoint path; default "/chat/completions". */
  chatPath?: string;
}

/** OpenAI-compatible chat completions client (Node built-in fetch). */
export class OpenAIAdapter implements ModelAdapter {
  private config: OpenAIConfig;
  private fetchImpl: typeof fetch;

  constructor(config: OpenAIConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async generate(messages: Message[], tools: Tool[]): Promise<Message> {
    const body = {
      model: this.config.model,
      messages,
      tools: tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
    };
    const chatPath = this.config.chatPath ?? "/chat/completions";
    const res = await this.fetchImpl(`${this.config.baseUrl}${chatPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.config.apiKey}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`model request failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    const choice = data.choices?.[0];
    const m = choice?.message;
    if (!m) throw new Error("model returned no message");

    const toolCalls: ToolCall[] = (m.tool_calls ?? []).flatMap((tc) => {
      if (!tc.id || !tc.function?.name || !tc.function.arguments) return [];
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(tc.function.arguments) as Record<string, unknown>;
      } catch {
        args = {};
      }
      return [{ id: tc.id, name: tc.function.name, arguments: args }];
    });

    const msg: Message = { role: "assistant", content: m.content ?? "" };
    if (choice?.finish_reason) msg.finishReason = choice.finish_reason;
    if (toolCalls.length > 0) msg.toolCalls = toolCalls;
    return msg;
  }
}
