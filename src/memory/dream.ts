import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { ModelAdapter } from "../model/adapter.js";
import type { Message } from "../types.js";
import { FileEventLog } from "../log/file-event-log.js";
import type { SemanticMemory } from "./types.js";
import { hashContent } from "./semantic-store.js";
import type { SemanticMemoryStore } from "./semantic-store.js";

/**
 * Human-in-the-loop gate for one candidate memory. Return true to keep and
 * persist it, false to drop it. Dream never writes without an approval (ADR-0007
 * guardrail: no unattended memory mutation).
 */
export type DreamReviewer = (memory: string) => Promise<boolean>;

export interface DreamOptions {
  /** Completed session log (JSONL, the single source of truth). */
  logFile: string;
  model: ModelAdapter;
  store: SemanticMemoryStore;
  reviewer: DreamReviewer;
}

export interface DreamResult {
  transcriptMessages: number;
  proposed: number;
  approved: number;
  rejected: number;
  memories: SemanticMemory[];
}

/**
 * Offline memory consolidation (ADR-0007 "Dream", M4 first slice): replay a
 * finished session transcript, ask the model to distill reusable lessons, then
 * gate each one through the reviewer before it lands in the semantic store.
 * It only appends memories — it never edits prompts or strategies, which keep
 * their own full eval + rollback + approval gates (`--improve`).
 */
export async function runDream(options: DreamOptions): Promise<DreamResult> {
  const log = FileEventLog.load(options.logFile);
  const messages = log.replayMessages();
  const candidates = await proposeMemories(options.model, messages);

  const memories: SemanticMemory[] = [];
  let approved = 0;
  let rejected = 0;
  for (const content of candidates) {
    const keep = await options.reviewer(content);
    if (!keep) {
      rejected++;
      continue;
    }
    // Schema v2 (design 14 §4): Dream only proposes `technique` lessons, and its
    // reviewer already is the human gate, so approved entries land `active` with
    // the log path as provenance (the coordinate §5.3 requires).
    const entry: SemanticMemory = {
      id: randomUUID(),
      type: "technique",
      content,
      status: "active",
      hash: hashContent(content),
      provenance: { logPath: options.logFile },
      source: options.logFile,
      createdAt: new Date().toISOString(),
    };
    options.store.append(entry);
    memories.push(entry);
    approved++;
  }

  return {
    transcriptMessages: messages.length,
    proposed: candidates.length,
    approved,
    rejected,
    memories,
  };
}

/** Ask the model to distill the transcript into reusable memory strings. */
export async function proposeMemories(model: ModelAdapter, messages: Message[]): Promise<string[]> {
  const previous = model.feature;
  model.feature = "dream";
  try {
    const resp = await model.generate([{ role: "user", content: buildDreamPrompt(messages) }], []);
    return parseMemories(resp.content);
  } finally {
    model.feature = previous;
  }
}

function buildDreamPrompt(messages: Message[]): string {
  const transcript = messages.map(formatMessage).join("\n");
  return [
    "You are consolidating a completed coding-agent session into reusable memories.",
    "Below is the session transcript. Extract 1-5 concrete, reusable lessons",
    "(techniques, pitfalls, or patterns), each as a self-contained sentence.",
    'Reply with ONLY a JSON array of strings, e.g. ["lesson one", "lesson two"].',
    "",
    "Transcript:",
    transcript || "(empty)",
  ].join("\n");
}

function formatMessage(m: Message): string {
  if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
    const calls = m.toolCalls.map((c) => c.name).join(", ");
    return `assistant: ${m.content}\n[assistant calls tool(s): ${calls}]`;
  }
  if (m.role === "tool") {
    return `tool result (${m.toolCallId ?? "unknown"}): ${truncate(m.content)}`;
  }
  return `${m.role}: ${m.content}`;
}

function truncate(text: string, max = 500): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/**
 * Extract a JSON array of non-empty strings from model text; tolerant of
 * markdown fences. Returns [] on any unparseable or empty input (fail-open to
 * "nothing to consolidate" rather than throwing the whole Dream run).
 */
export function parseMemories(text: string): string[] {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  } catch {
    return [];
  }
}

export interface DreamBatchOptions {
  /** Directory of completed session logs; *.jsonl files are consolidated in order. */
  logDir: string;
  model: ModelAdapter;
  store: SemanticMemoryStore;
  reviewer: DreamReviewer;
}

export interface DreamBatchResult {
  files: number;
  proposed: number;
  approved: number;
  rejected: number;
  memories: SemanticMemory[];
}

/** Enumerate *.jsonl logs under a directory, sorted for deterministic order. */
export function listLogFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => join(dir, name));
}

/**
 * Offline consolidation over many finished sessions (ADR-0007 "Dream" at its
 * intended offline-batch shape): run the single-log Dream for every *.jsonl
 * under a directory, summing counts and collecting approved memories into the
 * same store. The per-memory human gate is unchanged.
 */
export async function runDreamBatch(options: DreamBatchOptions): Promise<DreamBatchResult> {
  const files = listLogFiles(options.logDir);
  const memories: SemanticMemory[] = [];
  let proposed = 0;
  let approved = 0;
  let rejected = 0;

  for (const file of files) {
    const result = await runDream({
      logFile: file,
      model: options.model,
      store: options.store,
      reviewer: options.reviewer,
    });
    proposed += result.proposed;
    approved += result.approved;
    rejected += result.rejected;
    memories.push(...result.memories);
  }

  return { files: files.length, proposed, approved, rejected, memories };
}
