import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelAdapter } from "../model/adapter.js";
import type { Message } from "../types.js";
import { FileEventLog } from "../log/file-event-log.js";
import type { LogEvent } from "../log/events.js";
import { MEMORY_TYPES, type DreamProposal, type DreamSource, type MemoryType, type SemanticMemory } from "./types.js";
import { hashContent, type SemanticMemoryStore } from "./semantic-store.js";
import { exactDuplicate } from "./dedupe.js";
import { snapshotStore } from "./versions.js";

/**
 * Dream 2.0 (design 14 §7): propose and adopt are two separate, repeatable
 * steps. `--dream --out DIR` distils a finished transcript into proposals in an
 * independent directory and never touches the store; `--dream --apply DIR`
 * snapshots, gates, and merges them. A proposal without event-level `sources`
 * is dropped on parse — no guessing, no backfill.
 */

/** Human-in-the-loop gate for one proposal. Return true to keep it. */
export type DreamReviewer = (proposal: DreamProposal) => Promise<boolean>;

/** Enumerate *.jsonl logs under a directory, sorted for deterministic order. */
export function listLogFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => join(dir, name));
}

// ---------------------------------------------------------------------------
// Propose: transcript → proposals (no store mutation)
// ---------------------------------------------------------------------------

export interface ProposeDreamOptions {
  model: ModelAdapter;
  /** Proposal directory: `proposal.jsonl` + `diff.md` land here. */
  outDir: string;
  /** Live memories, so the model can propose a `supersedes` on contradiction. */
  store: SemanticMemoryStore;
  logFile?: string;
  logDir?: string;
}

export interface ProposeResult {
  proposals: DreamProposal[];
  outDir: string;
  proposalFile: string;
  diffFile: string;
  /** Candidates dropped because no event-level source survived parsing. */
  droppedNoSources: number;
}

/** Distil one log file (or every *.jsonl under `logDir`) into a proposal dir. */
export async function proposeDream(options: ProposeDreamOptions): Promise<ProposeResult> {
  const files = options.logDir ? listLogFiles(options.logDir) : options.logFile ? [options.logFile] : [];
  const active = options.store.activeMemories;
  const proposals: DreamProposal[] = [];
  let droppedNoSources = 0;
  for (const file of files) {
    const result = await proposeDreamProposals(options.model, file, active);
    proposals.push(...result.proposals);
    droppedNoSources += result.droppedNoSources;
  }
  return { proposals, ...writeProposalDir(proposals, options.outDir, options.store), droppedNoSources };
}

/** Ask the model for proposals from one transcript (event-indexed sources). */
export async function proposeDreamProposals(
  model: ModelAdapter,
  logFile: string,
  activeMemories: readonly SemanticMemory[] = [],
): Promise<{ proposals: DreamProposal[]; droppedNoSources: number }> {
  const log = FileEventLog.load(logFile);
  const transcript = renderTranscript(log.events);
  const previous = model.feature;
  model.feature = "dream";
  try {
    const resp = await model.generate(
      [{ role: "user", content: buildDreamPrompt(transcript, logFile, activeMemories) }],
      [],
    );
    return parseProposals(resp.content, logFile, log.events.length);
  } finally {
    model.feature = previous;
  }
}

/**
 * Extract a JSON array of proposal objects from model text; tolerant of
 * markdown fences. Drops candidates with no surviving `sources`, invalid
 * `type`, or empty `content`. A source only counts when its `eventIndex` is a
 * non-negative integer within the log (fail-open to "nothing to consolidate"
 * rather than throwing the whole Dream run).
 */
export function parseProposals(
  text: string,
  logPath: string,
  eventCount: number = Number.POSITIVE_INFINITY,
): { proposals: DreamProposal[]; droppedNoSources: number } {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return { proposals: [], droppedNoSources: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { proposals: [], droppedNoSources: 0 };
  }
  if (!Array.isArray(parsed)) return { proposals: [], droppedNoSources: 0 };

  const proposals: DreamProposal[] = [];
  let droppedNoSources = 0;
  for (const raw of parsed) {
    const proposal = normalizeProposal(raw, logPath, eventCount);
    if (!proposal) continue;
    if (proposal.sources.length === 0) {
      droppedNoSources++;
      continue;
    }
    proposals.push(proposal);
  }
  return { proposals, droppedNoSources };
}

function normalizeProposal(raw: unknown, logPath: string, eventCount: number): DreamProposal | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;

  const content = typeof obj.content === "string" ? obj.content.trim() : "";
  if (!content) return undefined;
  const type = obj.type;
  if (typeof type !== "string" || !MEMORY_TYPES.includes(type as MemoryType)) return undefined;

  const confidence =
    obj.confidence === "low" || obj.confidence === "medium" || obj.confidence === "high"
      ? obj.confidence
      : undefined;

  const sources: DreamSource[] = [];
  for (const s of Array.isArray(obj.sources) ? obj.sources : []) {
    if (typeof s !== "object" || s === null) continue;
    const src = s as Record<string, unknown>;
    const eventIndex = src.eventIndex;
    if (typeof eventIndex !== "number" || !Number.isInteger(eventIndex) || eventIndex < 0) continue;
    if (eventIndex >= eventCount) continue;
    const quote = typeof src.quote === "string" && src.quote.trim() !== "" ? src.quote.trim() : undefined;
    sources.push({ logPath, eventIndex, ...(quote ? { quote } : {}) });
  }

  const supersedes = Array.isArray(obj.supersedes)
    ? obj.supersedes.filter((x): x is string => typeof x === "string")
    : [];

  return { content, type: type as MemoryType, ...(confidence ? { confidence } : {}), sources, supersedes };
}

function buildDreamPrompt(transcript: string, logPath: string, activeMemories: readonly SemanticMemory[]): string {
  const existing = activeMemories.length
    ? activeMemories.map((m) => `- [${m.id}] ${m.type}: ${m.content}`).join("\n")
    : "(none)";
  return [
    "You are consolidating a completed coding-agent session into reusable memory proposals.",
    "Each proposal is shown to a human before it is adopted; nothing you write is stored yet.",
    "",
    "Reply with ONLY a JSON array of objects. Each object has:",
    '  "content": a self-contained sentence (the lesson, technique, or pitfall),',
    '  "type": one of "user" | "feedback" | "project" | "reference" | "technique",',
    '  "confidence": "low" | "medium" | "high" (optional),',
    '  "sources": [ { "eventIndex": <int>, "quote": "<short verbatim snippet>" } ] — REQUIRED,',
    '             cite the bracketed [N] line(s) the lesson came from and quote the original text,',
    '  "supersedes": [] — an array of existing memory ids this new lesson replaces (see below).',
    "",
    "Rules:",
    "- Extract 1-5 lessons. Only propose a lesson you can point to a concrete [N] line for.",
    "- sources must be non-empty: a lesson with no evidence is discarded.",
    "- quote must be a verbatim substring of the cited line, at most 200 chars.",
    "- Only put an id in supersedes when the new lesson directly contradicts or replaces it.",
    "- Do not invent facts; stay close to the transcript.",
    "",
    "Existing active memories (only reference these ids in supersedes):",
    existing,
    "",
    `Session log (logPath: ${logPath}):`,
    transcript || "(empty)",
  ].join("\n");
}

function renderTranscript(events: readonly LogEvent[]): string {
  const lines: string[] = [];
  for (let i = 0; i < events.length; i++) {
    const text = formatEvent(events[i]!);
    if (text) lines.push(`[${i}] ${text}`);
  }
  return lines.join("\n");
}

function formatEvent(e: LogEvent): string | undefined {
  switch (e.type) {
    case "goal":
    case "assistant":
    case "steering":
      return formatMessage(e.message);
    case "tool_intent":
      return `tool call (${e.call.name}): ${truncate(JSON.stringify(e.call.arguments), 300)}`;
    case "tool_settled":
      return `tool result (${e.call.name}): ${truncate(e.result.output)}`;
    case "tool_error":
      return `tool error (${e.call.name}): ${truncate(e.error)}`;
    case "verify":
      return `verify \`${e.command}\`: ${e.exitCode === 0 ? "passed" : `failed (exit ${e.exitCode})`}`;
    case "diagnostics":
      return `diagnostics ${e.path}: ${e.error ?? `${e.diagnostics.length} of ${e.total} shown`}`;
    case "compaction":
      return `[compressed summary of ${e.compactedCount} earlier event(s)] ${truncate(e.summary)}`;
    case "usage":
    case "budget":
    case "model_call":
    case "model_switch":
    case "termination":
      return undefined;
  }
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

// ---------------------------------------------------------------------------
// Proposal directory: proposal.jsonl + diff.md
// ---------------------------------------------------------------------------

export function writeProposalDir(
  proposals: DreamProposal[],
  outDir: string,
  store: SemanticMemoryStore,
): { outDir: string; proposalFile: string; diffFile: string } {
  mkdirSync(outDir, { recursive: true });
  const proposalFile = join(outDir, "proposal.jsonl");
  writeFileSync(
    proposalFile,
    proposals.length === 0 ? "" : `${proposals.map((p) => JSON.stringify(p)).join("\n")}\n`,
  );
  const diffFile = join(outDir, "diff.md");
  writeFileSync(diffFile, renderProposalDiff(proposals, store));
  return { outDir, proposalFile, diffFile };
}

/** Human-readable diff, with an old-vs-new comparison for every supersede. */
export function renderProposalDiff(proposals: DreamProposal[], store: SemanticMemoryStore): string {
  const byId = new Map(store.memories.map((m) => [m.id, m]));
  const lines: string[] = [`# Dream proposals · ${proposals.length}`, ""];
  if (proposals.length === 0) {
    lines.push("(no proposals)");
    return `${lines.join("\n")}\n`;
  }
  proposals.forEach((p, i) => {
    lines.push(`## ${i + 1}. ${p.type}${p.confidence ? ` (${p.confidence})` : ""}`, "", p.content, "");
    lines.push("Sources:");
    for (const s of p.sources) {
      lines.push(`- ${s.logPath}#${s.eventIndex}${s.quote ? ` — "${truncate(s.quote, 120)}"` : ""}`);
    }
    lines.push("");
    if (p.supersedes.length > 0) {
      lines.push("Supersedes:");
      for (const id of p.supersedes) {
        const old = byId.get(id);
        lines.push(`- [${id}] ${old ? old.content : "(unknown id — skipped on apply)"}`);
      }
      lines.push("");
    }
  });
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Apply: snapshot → gate → merge (the one sanctioned rewrite)
// ---------------------------------------------------------------------------

export interface ApplyDreamOptions {
  /** Proposal directory written by `--dream --out`. */
  proposalDir: string;
  store: SemanticMemoryStore;
  reviewer: DreamReviewer;
}

export interface ApplyDreamResult {
  snapshotPath: string;
  proposed: number;
  approved: number;
  rejected: number;
  /** Exact duplicates skipped before the human gate (design 14 §6.3 gate B). */
  skippedAlreadyKnown: number;
  applied: SemanticMemory[];
}

/** Read the proposal directory back (fail-closed on a corrupt line). */
export function readProposalDir(dir: string): DreamProposal[] {
  const file = join(dir, "proposal.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n");
  const out: DreamProposal[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as DreamProposal);
    } catch (e) {
      throw new Error(`corrupt proposal dir at ${file}:${i + 1}: ${(e as Error).message}`);
    }
  }
  return out;
}

/**
 * Adopt a proposal directory: snapshot first, then per proposal run gate B
 * (exact duplicate) and gate C (human), mark superseded entries, and rewrite
 * the store once. The snapshot makes the pre-apply state always recoverable.
 */
export async function applyDream(options: ApplyDreamOptions): Promise<ApplyDreamResult> {
  const proposals = readProposalDir(options.proposalDir);
  const snapshotPath = snapshotStore(options.store, "apply");

  const entries = [...options.store.memories];
  const added = new Set<string>();
  const applied: SemanticMemory[] = [];
  let approved = 0;
  let rejected = 0;
  let skippedAlreadyKnown = 0;

  for (const proposal of proposals) {
    const hash = hashContent(proposal.content);
    if (exactDuplicate(options.store, proposal.content) || added.has(hash)) {
      skippedAlreadyKnown++;
      continue;
    }
    const keep = await options.reviewer(proposal);
    if (!keep) {
      rejected++;
      continue;
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    for (const target of proposal.supersedes) {
      const old = entries.find((m) => m.id === target);
      if (old && old.status === "active") {
        old.status = "superseded";
        old.supersededBy = id;
        old.updatedAt = now;
      }
    }
    const source = proposal.sources[0]!;
    const entry: SemanticMemory = {
      id,
      type: proposal.type,
      content: proposal.content,
      status: "active",
      hash,
      provenance: {
        logPath: source.logPath,
        eventIndex: source.eventIndex,
        ...(source.quote ? { quote: source.quote } : {}),
      },
      ...(proposal.confidence ? { confidence: proposal.confidence } : {}),
      ...(proposal.supersedes.length > 0 ? { supersedes: proposal.supersedes } : {}),
      source: source.logPath,
      createdAt: now,
    };
    entries.push(entry);
    applied.push(entry);
    added.add(hash);
    approved++;
  }

  options.store.rewrite(entries);
  return { snapshotPath, proposed: proposals.length, approved, rejected, skippedAlreadyKnown, applied };
}
