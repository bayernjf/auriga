/**
 * The one writer an interactive session draws through.
 *
 * Everything that reaches a terminal goes through here so the spinner never
 * interleaves with text: any write clears the spinner line first, and starting
 * or stopping the spinner never leaves a stale frame behind. On a pipe the
 * writer degrades to plain appends — no cursor tricks, no timer.
 */

import type { Theme } from "./theme.js";

const CLEAR_LINE = "\r\u001b[2K";
const CLEAR_SCREEN = "\u001b[2J\u001b[H";

const UNICODE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ASCII_FRAMES = ["-", "\\", "|", "/"];

export interface TerminalWriterOptions {
  /** False on a pipe: never animate, never move the cursor. */
  interactive: boolean;
  /** Frame interval in ms; 80 is the usual terminal spinner cadence. */
  intervalMs?: number;
}

export class TerminalWriter {
  private timer: ReturnType<typeof setInterval> | undefined;
  private label = "";
  private startedAt = 0;
  private frame = 0;
  private drawn = false;

  constructor(
    private readonly stream: NodeJS.WritableStream,
    readonly theme: Theme,
    private readonly options: TerminalWriterOptions,
  ) {}

  /** Text as-is; a spinner frame on screen is cleared before it lands. */
  write(text: string): void {
    if (text === "") return;
    this.clearLine();
    this.stream.write(text);
  }

  /** `write(text)` plus a newline; an empty line is a blank line. */
  line(text = ""): void {
    this.write(`${text}\n`);
  }

  /** A dim line: the narration that should not compete with the content. */
  note(text: string): void {
    this.line(this.theme.style.dim(text));
  }

  /**
   * Start the spinner with a label. Restarting with a new label keeps the
   * running timer so consecutive waits do not stutter.
   */
  startSpinner(label: string): void {
    if (!this.options.interactive) return;
    this.label = label;
    if (this.timer === undefined) {
      this.startedAt = Date.now();
      this.timer = setInterval(() => this.draw(), this.options.intervalMs ?? 80);
      // A pending spinner must never be the reason the process stays alive.
      this.timer.unref?.();
    }
    this.draw();
  }

  stopSpinner(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.clearLine();
    this.label = "";
  }

  /** True while a wait is being animated. */
  get spinning(): boolean {
    return this.timer !== undefined;
  }

  /** Clear the screen and home the cursor; the session itself is untouched. */
  clearScreen(): void {
    if (!this.options.interactive) return;
    this.clearLine();
    this.stream.write(CLEAR_SCREEN);
  }

  private draw(): void {
    const frames = this.theme.symbols.ellipsis === "…" ? UNICODE_FRAMES : ASCII_FRAMES;
    const frame = frames[this.frame % frames.length] ?? frames[0] ?? "";
    this.frame += 1;
    const elapsed = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    this.clearLine();
    this.stream.write(this.theme.style.dim(`${frame} ${this.label} · ${elapsed}s`));
    this.drawn = true;
  }

  private clearLine(): void {
    if (!this.drawn) return;
    this.drawn = false;
    this.stream.write(CLEAR_LINE);
  }
}
