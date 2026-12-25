import type { LogEvent } from "../log/events.js";

/**
 * Cross-session aggregation for `auriga stats` (design 16 §3, design 17 §4).
 *
 * The accumulator is fed one event at a time so the CLI can stream a session
 * line by line without replaying it or holding the whole file in memory.
 */

export interface ToolStat {
  name: string;
  calls: number;
  failures: number;
  failureRate: number;
}

export interface ErrorStat {
  text: string;
  count: number;
}

export interface StatsReport {
  version: 1;
  sessions: number;
  terminationEvents: number;
  terminations: Record<string, number>;
  turns: { p50: number; p90: number; max: number };
  tokens: {
    promptTokens: number;
    completionTokens: number;
    cachedTokens: number;
    totalTokens: number;
    avgPerRun: number;
  };
  tools: ToolStat[];
  readMemoryCalls: number;
  errors: ErrorStat[];
  badLines: number;
}

export interface StatsAccumulator {
  sessions: number;
  terminationEvents: number;
  terminations: Map<string, number>;
  turns: number[];
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  tools: Map<string, { calls: number; failures: number }>;
  readMemoryCalls: number;
  errors: Map<string, number>;
  badLines: number;
  /** Per-session fields, reset by beginSession/endSession. */
  assistantInSession: number;
  sawTermination: boolean;
}

const ERROR_MAX_CHARS = 80;

function errorText(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= ERROR_MAX_CHARS ? oneLine : oneLine.slice(0, ERROR_MAX_CHARS);
}

export function createAccumulator(): StatsAccumulator {
  return {
    sessions: 0,
    terminationEvents: 0,
    terminations: new Map(),
    turns: [],
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    tools: new Map(),
    readMemoryCalls: 0,
    errors: new Map(),
    badLines: 0,
    assistantInSession: 0,
    sawTermination: false,
  };
}

export function beginSession(acc: StatsAccumulator): void {
  acc.sessions += 1;
  acc.assistantInSession = 0;
  acc.sawTermination = false;
}

export function addEvent(acc: StatsAccumulator, event: LogEvent): void {
  switch (event.type) {
    case "tool_intent": {
      const entry = acc.tools.get(event.call.name) ?? { calls: 0, failures: 0 };
      entry.calls += 1;
      acc.tools.set(event.call.name, entry);
      if (event.call.name === "read_memory") acc.readMemoryCalls += 1;
      break;
    }
    case "tool_error": {
      const entry = acc.tools.get(event.call.name) ?? { calls: 0, failures: 0 };
      entry.failures += 1;
      acc.tools.set(event.call.name, entry);
      const text = errorText(event.error);
      if (text) acc.errors.set(text, (acc.errors.get(text) ?? 0) + 1);
      break;
    }
    case "tool_settled": {
      if (!event.result.ok) {
        const entry = acc.tools.get(event.call.name) ?? { calls: 0, failures: 0 };
        entry.failures += 1;
        acc.tools.set(event.call.name, entry);
      }
      break;
    }
    case "usage":
      acc.promptTokens += event.usage.promptTokens;
      acc.completionTokens += event.usage.completionTokens;
      acc.totalTokens += event.usage.totalTokens;
      acc.cachedTokens += event.usage.cacheReadTokens ?? 0;
      break;
    case "termination": {
      acc.sawTermination = true;
      acc.terminationEvents += 1;
      acc.terminations.set(event.term.reason, (acc.terminations.get(event.term.reason) ?? 0) + 1);
      acc.turns.push(event.term.turns);
      break;
    }
    case "model_call": {
      if (!event.ok && event.error) {
        const text = errorText(event.error);
        acc.errors.set(text, (acc.errors.get(text) ?? 0) + 1);
      }
      break;
    }
    case "assistant":
      acc.assistantInSession += 1;
      break;
    case "model_switch":
      break;
    default:
      break;
  }
}

export function endSession(acc: StatsAccumulator): void {
  // A session killed before it wrote a termination still ran for some turns.
  if (!acc.sawTermination && acc.assistantInSession > 0) acc.turns.push(acc.assistantInSession);
}

/** Nearest-rank percentile on a sorted copy; empty list → 0. */
function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const value = sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
  return Math.round(value * 10) / 10;
}

export function buildReport(acc: StatsAccumulator): StatsReport {
  const terminations: Record<string, number> = {};
  for (const [reason, count] of [...acc.terminations].sort((a, b) => a[0].localeCompare(b[0]))) {
    terminations[reason] = count;
  }
  const tools: ToolStat[] = [...acc.tools]
    .map(([name, entry]) => ({
      name,
      calls: entry.calls,
      failures: entry.failures,
      failureRate: entry.calls > 0 ? Math.round((entry.failures / entry.calls) * 1000) / 1000 : 0,
    }))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, 10);
  const errors: ErrorStat[] = [...acc.errors]
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text))
    .slice(0, 5);
  return {
    version: 1,
    sessions: acc.sessions,
    terminationEvents: acc.terminationEvents,
    terminations,
    turns: {
      p50: percentile(acc.turns, 50),
      p90: percentile(acc.turns, 90),
      max: acc.turns.length > 0 ? Math.max(...acc.turns) : 0,
    },
    tokens: {
      promptTokens: acc.promptTokens,
      completionTokens: acc.completionTokens,
      cachedTokens: acc.cachedTokens,
      totalTokens: acc.totalTokens,
      avgPerRun: acc.sessions > 0 ? Math.round(acc.totalTokens / acc.sessions) : 0,
    },
    tools,
    readMemoryCalls: acc.readMemoryCalls,
    errors,
    badLines: acc.badLines,
  };
}

/** Pure convenience for tests and embedders: aggregate a list of sessions. */
export function aggregateSessions(
  sessions: readonly { events: readonly LogEvent[] }[],
  badLines = 0,
): StatsReport {
  const acc = createAccumulator();
  acc.badLines = badLines;
  for (const session of sessions) {
    beginSession(acc);
    for (const event of session.events) addEvent(acc, event);
    endSession(acc);
  }
  return buildReport(acc);
}

/** Fixed-width report for the terminal; `--json` uses StatsReport directly. */
export function formatStats(report: StatsReport): string {
  const terminations =
    Object.entries(report.terminations)
      .map(([reason, count]) => `${reason}=${count}`)
      .join(" ") || "(none)";
  const lines: string[] = [];
  lines.push(`Sessions: ${report.sessions}  terminationEvents=${report.terminationEvents}  badLines=${report.badLines}`);
  lines.push(`Terminations: ${terminations}`);
  lines.push(`Turns: p50=${report.turns.p50} p90=${report.turns.p90} max=${report.turns.max}`);
  lines.push(
    `Tokens: prompt=${report.tokens.promptTokens} completion=${report.tokens.completionTokens} ` +
      `cached=${report.tokens.cachedTokens} total=${report.tokens.totalTokens} avg/session=${report.tokens.avgPerRun}`,
  );
  lines.push(`Memory: read_memory calls=${report.readMemoryCalls}`);
  if (report.tools.length === 0) {
    lines.push("Tools: (none)");
  } else {
    lines.push("Tools:");
    const nameWidth = Math.max(...report.tools.map((t) => t.name.length), 4);
    for (const tool of report.tools) {
      lines.push(
        `  ${tool.name.padEnd(nameWidth)}  calls=${tool.calls}  failures=${tool.failures}  failureRate=${tool.failureRate}`,
      );
    }
  }
  if (report.errors.length > 0) {
    lines.push("Errors:");
    for (const error of report.errors) lines.push(`  ${error.count}  ${error.text}`);
  }
  lines.push(
    `TOTAL sessions=${report.sessions} terminations=${report.terminationEvents} ` +
      `promptTokens=${report.tokens.promptTokens} totalTokens=${report.tokens.totalTokens}`,
  );
  return `${lines.join("\n")}\n`;
}