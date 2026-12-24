import type { Message } from "../types.js";
import type { ModelAdapter } from "./adapter.js";
import type { Summarizer } from "../context/compression.js";

/** Summarizes early messages with the same model adapter (M4-2). */
export class ModelSummarizer implements Summarizer {
  private model: ModelAdapter;

  constructor(model: ModelAdapter) {
    this.model = model;
  }

  /** Usage of the last summary call, straight from the adapter. */
  get lastUsage() {
    return this.model.lastUsage;
  }

  async summarize(messages: Message[]): Promise<string> {
    const text = messages.map((m) => `${m.role}: ${m.content}`).join("\n");
    const resp = await this.model.generate(
      [
        {
          role: "user",
          content: `Summarize this conversation so an agent can continue the task without losing goals, decisions, tool results, or open issues. Be concise.\n\n${text}`,
        },
      ],
      [],
    );
    return resp.content;
  }
}
