import type { Message, Tool } from "../types.js";
import type { ContextAssembler, Session } from "../session.js";

/** Turns a slice of early messages into a short summary (M4-2). */
export interface Summarizer {
  summarize(messages: Message[]): Promise<string>;
}

export interface CompressingAssemblerOptions {
  /** Compress once the message count exceeds this threshold. */
  maxMessages: number;
  /** Keep this many most-recent messages after compression. */
  keepMessages: number;
  summarizer: Summarizer;
}

/** Wraps an assembler and compresses early messages into a system summary (Hermes-style). */
export class CompressingAssembler implements ContextAssembler {
  private inner: ContextAssembler;
  private options: CompressingAssemblerOptions;

  constructor(inner: ContextAssembler, options: CompressingAssemblerOptions) {
    this.inner = inner;
    this.options = options;
  }

  async build(session: Session, tools: Tool[]): Promise<Message[]> {
    const msgs = session.messages;
    if (msgs.length <= this.options.maxMessages) {
      return this.inner.build(session, tools);
    }

    const oldCount = msgs.length - this.options.keepMessages;
    if (oldCount <= 0) {
      return this.inner.build(session, tools);
    }

    const old = msgs.slice(0, oldCount);
    const recent = msgs.slice(oldCount);
    const summary = await this.options.summarizer.summarize(old);
    const summaryMessage: Message = {
      role: "system",
      content: `[compressed summary of ${oldCount} earlier message(s)]\n${summary}`,
    };
    return this.inner.build({ ...session, messages: [summaryMessage, ...recent] }, tools);
  }
}
