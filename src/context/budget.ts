import type { Message, TokenUsage, Tool } from "../types.js";
import type { Summarizer } from "./compression.js";

/**
 * Pre-request token budget (design 16 §2, design 17 §3).
 *
 * The loop replays the full event log on every turn, so without a budget a
 * long tool-heavy session grows until the gateway rejects the request. This
 * module estimates the request, calibrates the estimate against real provider
 * usage, and trims old tool output / old turns / summarises old history until
 * it fits. Still too large: fail closed instead of sending a doomed request.
 */

/** Tokens held back for provider-side estimation error. */
export const DEFAULT_BUDGET_SAFETY_MARGIN = 2048;

/** Tool result shrinking keeps the head and the tail (Aider-style). */
export const TRIM_HEAD_CHARS = 2000;
export const TRIM_TAIL_CHARS = 1000;

export type BudgetAction = "none" | "trim-tools" | "drop-turns" | "compress" | "abort";

/** ASCII runs are ~4 chars/token; CJK/emoji ~1.5 chars/token. */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    if (ch.codePointAt(0)! < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4 + other / 1.5);
}

export function estimateTools(tools: readonly Tool[]): number {
  return estimateTokens(JSON.stringify(tools));
}

/** Per-message structural overhead (role, delimiters, tool_calls keys). */
const MESSAGE_OVERHEAD_TOKENS = 8;

export function estimateMessage(message: Message): number {
  let tokens = MESSAGE_OVERHEAD_TOKENS + estimateTokens(message.content ?? "");
  if (message.toolCalls && message.toolCalls.length > 0) {
    tokens += estimateTokens(JSON.stringify(message.toolCalls));
  }
  if (message.toolCallId !== undefined) tokens += 4;
  return tokens;
}

export function estimateRequest(messages: readonly Message[], tools: readonly Tool[]): number {
  let tokens = 0;
  for (const message of messages) tokens += estimateMessage(message);
  return tokens + estimateTools(tools);
}

/** `available = contextWindow − outputReserve − safetyMargin`. */
export function availableTokens(
  contextWindow: number,
  outputReserve: number,
  safetyMargin: number = DEFAULT_BUDGET_SAFETY_MARGIN,
): number {
  return Math.max(0, contextWindow - outputReserve - safetyMargin);
}

/**
 * EWMA calibration of the estimate against real `promptTokens`. The estimate
 * is usually 10–25% low for real sessions; the factor only lives in the
 * session and is written to `budget` events for replay.
 */
export class BudgetCalibrator {
  private current = 1;
  private readonly weight: number;

  constructor(weight = 0.3) {
    this.weight = weight;
  }

  get factor(): number {
    return this.current;
  }

  observe(estimated: number, actual: number): void {
    if (!(estimated > 0) || !(actual > 0)) return;
    const ratio = actual / estimated;
    this.current = this.current * (1 - this.weight) + ratio * this.weight;
  }

  adjust(estimated: number): number {
    return Math.ceil(estimated * this.current);
  }
}

interface Group {
  messages: Message[];
  system: boolean;
}

/** Split into pairing-safe groups: an assistant tool-call message travels with its tool results. */
function groupMessages(messages: readonly Message[]): Group[] {
  const groups: Group[] = [];
  let i = 0;
  while (i < messages.length) {
    const message = messages[i]!;
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const ids = new Set(message.toolCalls.map((call) => call.id));
      const group = [message];
      let j = i + 1;
      while (j < messages.length) {
        const next = messages[j]!;
        if (next.role !== "tool" || !ids.has(next.toolCallId ?? "")) break;
        group.push(next);
        j += 1;
      }
      groups.push({ messages: group, system: false });
      i = j;
      continue;
    }
    groups.push({ messages: [message], system: message.role === "system" });
    i += 1;
  }
  return groups;
}

function flatten(groups: readonly Group[]): Message[] {
  return groups.flatMap((group) => group.messages);
}

function trimToolContent(content: string): { content: string; droppedChars: number } | undefined {
  const overhead = TRIM_HEAD_CHARS + TRIM_TAIL_CHARS + 48;
  if (content.length <= overhead) return undefined;
  const omitted = content.length - TRIM_HEAD_CHARS - TRIM_TAIL_CHARS;
  return {
    content: `${content.slice(0, TRIM_HEAD_CHARS)}\n...[trimmed ${omitted} chars]...\n${content.slice(-TRIM_TAIL_CHARS)}`,
    droppedChars: omitted,
  };
}

function charsOf(messages: readonly Message[]): number {
  return messages.reduce((sum, message) => sum + (message.content?.length ?? 0), 0);
}

export interface BudgetInput {
  messages: Message[];
  tools: Tool[];
  /** Tokens available for the request (see `availableTokens`). */
  available: number;
  calibrator?: BudgetCalibrator;
  /** Enables the compression rung when trimming and dropping are not enough. */
  summarizer?: Summarizer;
}

export interface BudgetDecision {
  messages: Message[];
  action: BudgetAction;
  /** Calibrated estimate of the final request. */
  estimated: number;
  originalEstimated: number;
  available: number;
  droppedMessages: number;
  droppedChars: number;
  /** Usage of the summariser call when the compression rung ran. */
  summarizerUsage?: TokenUsage;
}

/**
 * Apply the four-rung ladder: trim tool output → drop oldest turn groups →
 * compress old half with a summary → abort (fail closed).
 */
export async function applyBudget(input: BudgetInput): Promise<BudgetDecision> {
  const toolsTokens = estimateTools(input.tools);
  const measure = (messages: readonly Message[]): number => {
    let tokens = toolsTokens;
    for (const message of messages) tokens += estimateMessage(message);
    return input.calibrator ? input.calibrator.adjust(tokens) : tokens;
  };

  const originalEstimated = measure(input.messages);
  const base = {
    originalEstimated,
    available: input.available,
    droppedMessages: 0,
    droppedChars: 0,
  };
  if (originalEstimated <= input.available) {
    return { messages: input.messages, action: "none", estimated: originalEstimated, ...base };
  }

  let messages = [...input.messages];
  let droppedMessages = 0;
  let droppedChars = 0;

  // Rung 1: shrink the oldest tool results one at a time.
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role !== "tool") continue;
    const trimmed = trimToolContent(message.content ?? "");
    if (!trimmed) continue;
    messages = [...messages.slice(0, i), { ...message, content: trimmed.content }, ...messages.slice(i + 1)];
    droppedChars += trimmed.droppedChars;
    const estimated = measure(messages);
    if (estimated <= input.available) {
      return {
        messages,
        action: "trim-tools",
        estimated,
        ...base,
        droppedChars,
      };
    }
  }

  // Rung 2: drop the oldest non-system groups whole (never split a call pair).
  // Stop while two non-system groups remain, so the compression rung below
  // still has an old half to summarise instead of leaving one lone message.
  for (;;) {
    const groups = groupMessages(messages);
    const nonSystem = groups.filter((group) => !group.system);
    if (nonSystem.length <= 2) break;
    const index = groups.findIndex((group) => !group.system);
    if (index === -1) break;
    const removed = groups[index]!;
    droppedMessages += removed.messages.length;
    droppedChars += charsOf(removed.messages);
    messages = flatten([...groups.slice(0, index), ...groups.slice(index + 1)]);
    const estimated = measure(messages);
    if (estimated <= input.available) {
      return { messages, action: "drop-turns", estimated, ...base, droppedMessages, droppedChars };
    }
  }

  // Rung 3: summarise the old half of what remains.
  if (input.summarizer) {
    const groups = groupMessages(messages);
    const nonSystem = groups.filter((group) => !group.system);
    const compressCount = Math.floor(nonSystem.length / 2);
    if (compressCount > 0) {
      const compressSet = new Set(nonSystem.slice(0, compressCount));
      const oldMessages = flatten([...compressSet]);
      const summary = await input.summarizer.summarize(oldMessages);
      const summaryMessage: Message = {
        role: "system",
        content: `[budget summary of ${oldMessages.length} earlier message(s)]\n${summary}`,
      };
      const nextGroups: Group[] = [];
      let inserted = false;
      for (const group of groups) {
        if (compressSet.has(group)) {
          if (!inserted) {
            nextGroups.push({ messages: [summaryMessage], system: true });
            inserted = true;
          }
          continue;
        }
        nextGroups.push(group);
      }
      messages = flatten(nextGroups);
      droppedMessages += oldMessages.length;
      droppedChars += charsOf(oldMessages);
      const estimated = measure(messages);
      const usage = input.summarizer.lastUsage;
      const decision: BudgetDecision = {
        messages,
        action: estimated <= input.available ? "compress" : "abort",
        estimated,
        ...base,
        droppedMessages,
        droppedChars,
        ...(usage !== undefined ? { summarizerUsage: usage } : {}),
      };
      return decision;
    }
  }

  return { messages, action: "abort", estimated: measure(messages), ...base, droppedMessages, droppedChars };
}