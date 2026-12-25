import { spawn, type ChildProcess } from "node:child_process";

/** Per-stream capture limit for shell-like commands (256 KiB of text). */
export const MAX_CAPTURE_CHARS = 262_144;

/**
 * Bounded text capture that keeps both ends of a noisy stream. The omitted
 * count is part of the rendered output so a truncated result is explicit.
 */
export class BoundedTextBuffer {
  private head = "";
  private tail = "";
  private totalChars = 0;

  constructor(private readonly limit = MAX_CAPTURE_CHARS) {}

  append(text: string): void {
    this.totalChars += text.length;
    const half = Math.max(1, Math.floor(this.limit / 2));
    if (this.totalChars <= this.limit) {
      this.head += text;
      return;
    }
    if (this.head.length > half) {
      this.tail = this.head.slice(half) + this.tail;
      this.head = this.head.slice(0, half);
    }
    const headRoom = Math.max(0, half - this.head.length);
    if (headRoom > 0) {
      this.head += text.slice(0, headRoom);
      text = text.slice(headRoom);
    }
    this.tail = (this.tail + text).slice(-half);
  }

  get truncated(): boolean {
    return this.totalChars > this.limit;
  }

  toString(): string {
    if (!this.truncated) return this.head;
    const omitted = this.totalChars - this.head.length - this.tail.length;
    return `${this.head}\n...[truncated: ${omitted} chars omitted]...\n${this.tail}`;
  }
}

/** Kill a command and its descendants, not just the shell that launched it. */
export function terminateProcessTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    killer.on("error", () => child.kill(signal));
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}
