import type { Message, Tool } from "../types.js";
import type { ModelAdapter } from "./adapter.js";

/** Scripted adapter for tests and the out-of-box M1 demo (mock-first). */
export class MockAdapter implements ModelAdapter {
  private responses: Message[];

  constructor(responses: Message[]) {
    this.responses = [...responses];
  }

  async generate(_messages: Message[], _tools: Tool[], _signal?: AbortSignal): Promise<Message> {
    return this.responses.shift() ?? { role: "assistant", content: "Done." };
  }
}
