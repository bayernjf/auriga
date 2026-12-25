import type { LogEvent } from "../log/events.js";
import type { TokenUsage } from "../types.js";

/**
 * Session timeline for `auriga trace` (AU-87).
 *
 * A session log is an append-only event stream; reading it by hand means
 * scrolling JSONL. `buildTrace` turns the stream into one line per event with
 * wall-clock offsets and calls out the first deviation from a healthy run
 * (a failed model call, tool error, failed verify, budget abort, truncated
 * output or a non-`completed` termination), so a failed task can be diagnosed
 * from its first problem instead of from the last line of the file.
 */

export interface TraceRecord {
  /** 1-based line in the log file. */
  line: number;
  event: LogEvent;
}

export interface TraceEntry {
  line: number;
  at?: number;
  /** Milliseconds since the first timed event. */
  offsetMs?: number;
  kind: LogEvent["type"];
  summary: string;
  /** Set when this event deviates from a healthy run; `firstProblem` is the earliest one. */
  problem?: string;
}

export interface TraceProblem {
  line: number;
  at?: number;
  offsetMs?: number;
  kind: LogEvent["type"];
  detail: string;
}

export interface TraceTotals {
  events: number;
  turns: number;
  modelCalls: number;
  modelErrors: number;
  toolCalls: number;
  toolErrors: number;
  verifyFailures: number;
  tokens?: TokenUsage;
  elapsedMs?: number;
}

export interface TraceCorruptLine {
  line: number;
  error: string;
}

export interface TraceReport {
  version: 1;
  source: string;
  goal?: string;
  entries: TraceEntry[];
  /** First event that deviates from a healthy run, in log order. */
  firstProblem?: TraceProblem;
  termination?: { reason: string; turns: number; lastOutput: string };
  totals: TraceTotals;
  /** Lines that did not parse; a truncated tail shows up here. */
  corruptLines?: TraceCorruptLine[];
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function argsSummary(args: Record<string, unknown>): string {
  try {
    return clip(JSON.stringify(args), 100);
  } catch {
    return "{…}";
  }
}

function addUsage(a: TokenUsage | undefined, b: TokenUsage): TokenUsage {
  if (!a) return { ...b };
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    ...(a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined
      ? { cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0) }
      : {}),
    ...(a.reasoningTokens !== undefined || b.reasoningTokens !== undefined
      ? { reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0) }
      : {}),
  };
}

interface Described {
  summary: string;
  problem?: string;
}

function describe(event: LogEvent, toolStartedAt: Map<string, number | undefined>): Described {
  switch (event.type) {
    case "goal":
      return { summary: `goal: ${clip(oneLine(event.message.content), 120)}` };
    case "assistant": {
      const text = oneLine(event.message.content);
      const calls = event.message.toolCalls ?? [];
      const callText = calls.length
        ? ` → ${calls.map((c) => `${c.name}(${argsSummary(c.arguments)})`).join(", ")}`
        : "";
      const body = text ? `"${clip(text, 100)}"` : calls.length ? "(no text)" : "''";
      const truncated = event.message.finishReason === "length";
      return {
        summary: `assistant: ${body}${callText}${truncated ? " [finishReason=length]" : ""}`,
        ...(truncated ? { problem: "assistant output truncated (finishReason=length)" } : {}),
      };
    }
    case "steering":
      return { summary: `steering: ${clip(oneLine(event.message.content), 120)}` };
    case "tool_intent": {
      toolStartedAt.set(event.effectId, event.at);
      return { summary: `tool_intent ${event.call.name} ${argsSummary(event.call.arguments)}` };
    }
    case "tool_settled": {
      const started = toolStartedAt.get(event.effectId);
      const duration = started !== undefined && event.at !== undefined ? ` +${event.at - started}ms` : "";
      const result = event.result;
      const summary = `tool_settled ${event.call.name} ${result.ok ? "ok" : "failed"}${duration} output=${result.output.length} chars${
        result.truncated ? " (truncated)" : ""
      }${!result.ok && result.error ? ` error=${clip(oneLine(result.error), 100)}` : ""}`;
      return {
        summary,
        ...(!result.ok ? { problem: `tool failed: ${event.call.name}: ${clip(oneLine(result.error ?? "ok=false"), 120)}` } : {}),
      };
    }
    case "tool_error": {
      const detail = clip(oneLine(event.error), 120);
      return {
        summary: `tool_error ${event.call.name}: ${detail}`,
        problem: `tool error: ${event.call.name}: ${detail}`,
      };
    }
    case "verify": {
      const summary = `verify ${clip(oneLine(event.command), 80)} exit=${event.exitCode ?? "null"}`;
      return {
        summary,
        ...(event.exitCode !== 0 ? { problem: `verify failed: ${clip(oneLine(event.command), 80)} (exit ${event.exitCode ?? "null"})` } : {}),
      };
    }
    case "diagnostics": {
      const errors = event.diagnostics.filter((d) => d.severity === "error").length;
      const summary = event.error
        ? `diagnostics ${event.path} (${event.server}) unavailable: ${clip(oneLine(event.error), 100)}`
        : `diagnostics ${event.path} (${event.server}) ${errors} error(s), ${event.diagnostics.length} shown of ${event.total}${event.timedOut ? " (timed out)" : ""}`;
      const problem = event.error
        ? `diagnostics unavailable: ${clip(oneLine(event.error), 100)}`
        : errors > 0
          ? `diagnostics reported ${errors} error(s) in ${event.path}`
          : undefined;
      return { summary, ...(problem !== undefined ? { problem } : {}) };
    }
    case "compaction":
      return {
        summary: `compaction ${event.compactedCount} earlier event(s) summarised${event.parent ? ` (parent: ${event.parent})` : ""}`,
      };
    case "usage":
      return {
        summary: `usage total=${event.usage.totalTokens} (prompt ${event.usage.promptTokens}, completion ${event.usage.completionTokens})`,
      };
    case "budget": {
      const summary = `budget ${event.action} estimated=${event.estimated}${event.actual !== undefined ? ` actual=${event.actual}` : ""} available=${event.available} dropped=${event.droppedMessages}msg/${event.droppedChars}chars`;
      return {
        summary,
        ...(event.action === "abort" ? { problem: `budget abort: estimated ${event.estimated} exceeds available ${event.available}` } : {}),
      };
    }
    case "model_call": {
      const summary = `model_call ${event.ok ? "ok" : "FAILED"} ${event.elapsedMs}ms ${event.requestBytes}B${
        event.model ? ` model=${event.model}` : ""
      }${!event.ok && event.error ? ` error=${clip(oneLine(event.error), 100)}` : ""}`;
      return {
        summary,
        ...(!event.ok ? { problem: `model call failed: ${clip(oneLine(event.error ?? "unknown error"), 120)}` } : {}),
      };
    }
    case "model_switch": {
      const usage = event.usage ? ` failed_attempt_usage=${event.usage.totalTokens}` : "";
      return {
        summary: `model_switch ${event.from} -> ${event.to} reason=${clip(oneLine(event.reason), 120)}${usage}`,
      };
    }
    case "termination": {
      const term = event.term;
      const summary = `termination ${term.reason} turns=${term.turns}${term.usage ? ` tokens=${term.usage.totalTokens}` : ""}`;
      return {
        summary,
        ...(term.reason !== "completed" ? { problem: `termination: ${term.reason}` } : {}),
      };
    }
  }
}

export function buildTrace(source: string, records: readonly TraceRecord[], corruptLines: readonly TraceCorruptLine[] = []): TraceReport {
  const entries: TraceEntry[] = [];
  const toolStartedAt = new Map<string, number | undefined>();
  const timed = records.filter((r) => typeof r.event.at === "number");
  const firstAt = timed.length ? timed[0]!.event.at! : undefined;
  let goal: string | undefined;
  let firstProblem: TraceProblem | undefined;
  let termination: TraceReport["termination"];
  let modelCalls = 0;
  let modelErrors = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let verifyFailures = 0;
  let tokens: TokenUsage | undefined;
  let assistants = 0;

  for (const { line, event } of records) {
    const { summary, problem } = describe(event, toolStartedAt);
    const at = typeof event.at === "number" ? event.at : undefined;
    const offsetMs = at !== undefined && firstAt !== undefined ? at - firstAt : undefined;
    entries.push({
      line,
      ...(at !== undefined ? { at } : {}),
      ...(offsetMs !== undefined ? { offsetMs } : {}),
      kind: event.type,
      summary,
      ...(problem !== undefined ? { problem } : {}),
    });
    if (problem !== undefined && firstProblem === undefined) {
      firstProblem = {
        line,
        ...(at !== undefined ? { at } : {}),
        ...(offsetMs !== undefined ? { offsetMs } : {}),
        kind: event.type,
        detail: problem,
      };
    }

    switch (event.type) {
      case "goal":
        if (goal === undefined) goal = event.message.content;
        break;
      case "assistant":
        assistants += 1;
        break;
      case "tool_intent":
        toolCalls += 1;
        break;
      case "tool_settled":
        if (!event.result.ok) toolErrors += 1;
        break;
      case "tool_error":
        toolErrors += 1;
        break;
      case "usage":
        tokens = addUsage(tokens, event.usage);
        break;
      case "model_call":
        modelCalls += 1;
        if (!event.ok) modelErrors += 1;
        break;
      case "model_switch":
        break;
      case "verify":
        if (event.exitCode !== 0) verifyFailures += 1;
        break;
      case "termination":
        termination = { reason: event.term.reason, turns: event.term.turns, lastOutput: event.term.lastOutput };
        break;
      default:
        break;
    }
  }

  const lastTimed = timed.length ? timed[timed.length - 1]!.event.at! : undefined;
  const elapsedMs = firstAt !== undefined && lastTimed !== undefined ? lastTimed - firstAt : undefined;
  if (tokens === undefined && records.length) {
    const termEvent = [...records].reverse().find((r) => r.event.type === "termination");
    if (termEvent && termEvent.event.type === "termination" && termEvent.event.term.usage) {
      tokens = termEvent.event.term.usage;
    }
  }

  return {
    version: 1,
    source,
    ...(goal !== undefined ? { goal } : {}),
    entries,
    ...(firstProblem !== undefined ? { firstProblem } : {}),
    ...(termination !== undefined ? { termination } : {}),
    totals: {
      events: records.length,
      turns: termination?.turns ?? assistants,
      modelCalls,
      modelErrors,
      toolCalls,
      toolErrors,
      verifyFailures,
      ...(tokens !== undefined ? { tokens } : {}),
      ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    },
    ...(corruptLines.length ? { corruptLines: [...corruptLines] } : {}),
  };
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** Offset from the start of the run: two decimals for the timeline, so sub-second steps stay visible. */
function offsetText(ms: number): string {
  return ms < 60_000 ? `+${(ms / 1000).toFixed(2)}s` : `+${(ms / 1000).toFixed(1)}s`;
}

/** Human timeline: one row per event, first problem marked, totals at the top. */
export function formatTrace(report: TraceReport): string {
  const out: string[] = [];
  out.push(`session: ${report.source}`);
  if (report.goal !== undefined) out.push(`goal: ${clip(oneLine(report.goal), 160)}`);
  const { totals } = report;
  const t = totals;
  out.push(
    `totals: ${t.events} events, turns ${t.turns}, model calls ${t.modelCalls}${t.modelErrors ? ` (${t.modelErrors} failed)` : ""}, tools ${t.toolCalls}${
      t.toolErrors ? ` (${t.toolErrors} failed)` : ""
    }, verify failures ${t.verifyFailures}${t.tokens ? `, tokens ${t.tokens.totalTokens}` : ""}${t.elapsedMs !== undefined ? `, elapsed ${seconds(t.elapsedMs)}` : ""}`,
  );
  if (report.firstProblem) {
    const p = report.firstProblem;
    const offset = p.offsetMs !== undefined ? ` (${offsetText(p.offsetMs)})` : "";
    out.push(`first problem: line ${p.line}${offset} [${p.kind}] ${p.detail}`);
  } else if (report.termination && report.termination.reason === "completed") {
    out.push("first problem: none found (the run terminated completed)");
  } else {
    out.push("first problem: none recorded");
  }
  if (report.termination) {
    const term = report.termination;
    const tail = oneLine(term.lastOutput);
    out.push(`termination: ${term.reason} after ${term.turns} turn(s)${tail ? ` — ${clip(tail, 120)}` : ""}`);
  }
  if (report.corruptLines?.length) {
    for (const c of report.corruptLines) out.push(`corrupt line ${c.line}: ${c.error}`);
  }
  out.push("");
  const width = Math.max(4, ...report.entries.map((e) => e.kind.length));
  for (const e of report.entries) {
    const offset = e.offsetMs !== undefined ? offsetText(e.offsetMs) : "-";
    const mark = e.line === report.firstProblem?.line ? "  ← first problem" : "";
    out.push(`${String(e.line).padStart(4)} ${offset.padStart(9)} ${e.kind.padEnd(width)}  ${e.summary}${mark}`);
  }
  return `${out.join("\n")}\n`;
}

/** Compact one-line summary of the first problem, for `auriga trace` callers in CI. */
export function formatFirstProblem(report: TraceReport): string {
  const p = report.firstProblem;
  if (!p) return "no problem recorded";
  const offset = p.offsetMs !== undefined ? ` (${offsetText(p.offsetMs)})` : "";
  return `line ${p.line}${offset} [${p.kind}] ${p.detail}`;
}