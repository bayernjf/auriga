import type { Message } from "../types.js";

export interface LoopDetector {
  feed(message: Message): boolean;
}

export function signatureOf(message: Message): string {
  const calls = (message.toolCalls ?? []).map((c) => `${c.name}(${JSON.stringify(c.arguments)})`).join(",");
  return `${message.content}\n${calls}`;
}

/** Detects N consecutive identical assistant signatures (Gemini CLI-style loop guard, ADR-0003). */
export class RepeatLoopDetector implements LoopDetector {
  private recent: string[] = [];
  private threshold: number;

  constructor(threshold = 3) {
    this.threshold = threshold;
  }

  feed(message: Message): boolean {
    const sig = signatureOf(message);
    this.recent.push(sig);
    if (this.recent.length > this.threshold) this.recent.shift();
    if (this.recent.length < this.threshold) return false;
    return this.recent.every((s) => s === sig);
  }
}
