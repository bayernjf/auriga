import type { Message, Tool } from "../types.js";

export interface ModelAdapter {
  generate(messages: Message[], tools: Tool[]): Promise<Message>;
}
