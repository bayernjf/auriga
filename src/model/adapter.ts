import type { Message, Tool } from "../types.js";

export interface ModelAdapter {
  generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message>;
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
