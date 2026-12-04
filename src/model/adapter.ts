import type { Message, TokenUsage, Tool } from "../types.js";

export interface ModelAdapter {
  generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message>;
  /**
   * Token usage of the most recent call, when the provider reported it. The
   * loop reads this right after each generate/generateStream and records it as
   * a `usage` event, so cost stops being a turns-only proxy.
   */
  readonly lastUsage?: TokenUsage | undefined;
  /**
   * Optional streaming variant: same final Message, but emits incremental text
   * deltas as they arrive. The loop only consumes the final Message; the CLI
   * uses onDelta for live output. Adapters without it fall back to generate.
   */
  generateStream?(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message>;
}
