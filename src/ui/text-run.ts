import { MarkdownStream } from "./markdown.js";
import type { Theme } from "./theme.js";

/**
 * One assistant message, drawn as markdown while it streams.
 *
 * The unit here is the message, not the delta: a delta can end mid-word or
 * mid-fence, so the stream has to survive across pushes. Handing each delta a
 * fresh `MarkdownStream` (the bug this class exists to prevent) drops every
 * buffered half-line and forgets the fence state, which shows up as a reply
 * whose text mostly never reaches the screen.
 */
export class TextRun {
  private stream: MarkdownStream | undefined;

  constructor(private readonly theme: Theme) {}

  /** True while a message is open. */
  get open(): boolean {
    return this.stream !== undefined;
  }

  /**
   * Open a run if one is not open yet. Returns true only on the first call, so
   * the caller draws its prefix exactly once per message.
   */
  begin(): boolean {
    if (this.stream) return false;
    this.stream = new MarkdownStream(this.theme);
    return true;
  }

  /** Feed one delta; returns the text that is ready to reach the terminal. */
  push(text: string): string {
    return this.stream?.push(text) ?? "";
  }

  /** Close the message; returns whatever was still buffered. */
  end(): string {
    if (!this.stream) return "";
    const rest = this.stream.flush();
    this.stream = undefined;
    return rest;
  }
}
