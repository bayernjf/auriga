import type { Message, TokenUsage, Tool } from "../types.js";
import type { ContextAssembler, Session } from "../session.js";

/** Turns a slice of early messages into a short summary (M4-2). */
export interface Summarizer {
  summarize(messages: Message[]): Promise<string>;
  /** Token usage of the most recent summarize call, when the model reported it. */
  readonly lastUsage?: TokenUsage | undefined;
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
  private pendingUsage: TokenUsage | undefined;

  constructor(inner: ContextAssembler, options: CompressingAssemblerOptions) {
    this.inner = inner;
    this.options = options;
  }

  /** Take the usage of the last summary call (once), so the loop can log it. */
  takeUsage(): TokenUsage | undefined {
    const usage = this.pendingUsage;
    this.pendingUsage = undefined;
    return usage;
  }

  async build(session: Session, tools: Tool[]): Promise<Message[]> {
    const msgs = session.messages;
    if (msgs.length <= this.options.maxMessages) {
      this.pendingUsage = undefined;
      return this.inner.build(session, tools);
    }

    const oldCount = msgs.length - this.options.keepMessages;
    if (oldCount <= 0) {
      this.pendingUsage = undefined;
      return this.inner.build(session, tools);
    }

    const old = msgs.slice(0, oldCount);
    const recent = msgs.slice(oldCount);
    const summary = await this.options.summarizer.summarize(old);
    this.pendingUsage = this.options.summarizer.lastUsage;
    const summaryMessage: Message = {
      role: "system",
      content: `[compressed summary of ${oldCount} earlier message(s)]\n${summary}`,
    };
    return this.inner.build({ ...session, messages: [summaryMessage, ...recent] }, tools);
  }
}
