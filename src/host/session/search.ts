import { readFileSync } from "node:fs";
import type { LogEvent } from "../../log/events.js";
import { SessionStore } from "./store.js";

/** Failure categories usable with `auriga sessions search --failure`. */
export const FAILURE_TYPES = ["permission", "tool", "model", "verify", "budget", "termination"] as const;
export type FailureType = (typeof FAILURE_TYPES)[number];

export interface SessionSearchOptions {
  cwd: string;
  root?: string;
  /** Only sessions whose recorded cwd equals this path. */
  project?: string;
  /** Skip sessions whose file mtime is older than this timestamp (ms). */
  sinceCutoff?: number;
  /** Failure categories; `["any"]` means any failure. */
  failures?: string[];
  /** Keyword terms; all terms must appear (case-insensitive). */
  query?: string;
}

export interface SessionSearchMatch {
  sessionId: string;
  cwd: string;
  title: string;
  line: number;
  eventType: LogEvent["type"];
  failureTypes: FailureType[];
  snippet: string;
  at?: number;
  updatedAt: number;
}

export interface SessionSearchReport {
  version: 1;
  query: string;
  matches: SessionSearchMatch[];
  scanned: number;
}

const PERMISSION_DENIAL =
  /requires danger level|declined by user|denied by permission|denied by PreToolUse|denied by policy|plan mode is read-only|permission denied/i;

export function isPermissionDenialError(error: string | undefined): boolean {
  return error !== undefined && PERMISSION_DENIAL.test(error);
}

/** Failure categories an event belongs to; an event may be both `tool` and `permission`. */
export function failureTypesFor(event: LogEvent): FailureType[] {
  const types: FailureType[] = [];
  if (event.type === "tool_settled" && !event.result.ok) {
    types.push("tool");
    if (isPermissionDenialError(event.result.error)) types.push("permission");
  } else if (event.type === "tool_error") {
    types.push("tool");
    if (isPermissionDenialError(event.error)) types.push("permission");
  } else if (event.type === "model_call" && !event.ok) {
    types.push("model");
  } else if (event.type === "verify" && event.exitCode !== 0) {
    types.push("verify");
  } else if (event.type === "budget" && event.action === "abort") {
    types.push("budget");
  } else if (event.type === "termination" && event.term.reason !== "completed") {
    types.push("termination");
  }
  return types;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** Flatten an event into searchable text (messages, tool errors, permission denials included). */
export function searchableText(event: LogEvent): string {
  switch (event.type) {
    case "goal":
    case "assistant":
    case "steering": {
      const calls = event.message.toolCalls ?? [];
      const callText = calls.map((c) => `${c.name} ${safeJson(c.arguments)}`).join("\n");
      return `${event.message.content}${callText ? `\n${callText}` : ""}`;
    }
    case "tool_intent":
      return `${event.call.name}\n${safeJson(event.call.arguments)}`;
    case "tool_settled":
      return `${event.call.name}\n${safeJson(event.call.arguments)}\n${event.result.output}\n${event.result.error ?? ""}`;
    case "tool_error":
      return `${event.call.name}\n${safeJson(event.call.arguments)}\n${event.error}`;
    case "verify":
      return `${event.command}\n${event.stdout}\n${event.stderr}`;
    case "diagnostics":
      return `${event.path}\n${event.server}\n${event.error ?? ""}\n${event.diagnostics.map((d) => d.message).join("\n")}`;
    case "compaction":
      return event.summary;
    case "usage":
      return event.model ?? "";
    case "model_call":
      return `${event.model ?? ""}\n${event.error ?? ""}`;
    case "model_switch":
      return `${event.from} ${event.to} ${event.reason}`;
    case "budget":
      return `${event.action} ${event.estimated} ${event.available}`;
    case "termination":
      return `${event.term.reason}\n${event.term.lastOutput}`;
  }
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Parse/validate a `--failure` value (comma-separated, or `any`). */
export function parseFailureFilter(value: string | undefined): string[] {
  if (value === undefined) return [];
  const parts = value.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) throw new Error("--failure requires a category: permission, tool, model, verify, budget, termination, or any");
  for (const part of parts) {
    if (part !== "any" && !(FAILURE_TYPES as readonly string[]).includes(part)) {
      throw new Error(`--failure: unknown category "${part}" (expected ${FAILURE_TYPES.join(", ")} or any)`);
    }
  }
  return [...new Set(parts)];
}

/**
 * Search stored session logs for keyword and failure predicates (AU-89). Finds
 * matches in messages, tool calls/errors and permission denials, and reports the
 * exact session/line so the result can be fed to `trace` or `sessions fork --at`.
 */
export function searchSessions(options: SessionSearchOptions): SessionSearchReport {
  const terms = (options.query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filters = options.failures ?? [];
  if (terms.length === 0 && filters.length === 0) {
    throw new Error("sessions search needs a query or --failure");
  }
  const store = new SessionStore({ cwd: options.cwd, ...(options.root !== undefined ? { root: options.root } : {}) });
  let summaries = store.listAll();
  if (options.project !== undefined) {
    const project = options.project;
    summaries = summaries.filter((entry) => entry.cwd === project);
  }
  if (options.sinceCutoff !== undefined) {
    summaries = summaries.filter((entry) => entry.updatedAt >= options.sinceCutoff!);
  }

  const matches: SessionSearchMatch[] = [];
  let scanned = 0;
  for (const summary of summaries) {
    const path = store.pathAnywhere(summary.sessionId);
    if (path === undefined) continue;
    let content: string;
    try {
      content = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    scanned += 1;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]!.trim();
      if (!raw) continue;
      let event: LogEvent;
      try {
        const parsed = JSON.parse(raw) as { type?: unknown };
        if (typeof parsed !== "object" || parsed === null || typeof parsed.type !== "string") continue;
        event = parsed as LogEvent;
      } catch {
        continue;
      }
      const types = failureTypesFor(event);
      if (filters.length > 0) {
        const wanted = filters.includes("any") ? types.length > 0 : filters.some((f) => types.includes(f as FailureType));
        if (!wanted) continue;
      }
      const text = searchableText(event);
      const lower = text.toLowerCase();
      if (terms.length > 0 && !terms.every((term) => lower.includes(term))) continue;
      matches.push({
        sessionId: summary.sessionId,
        cwd: summary.cwd,
        title: summary.title,
        line: i + 1,
        eventType: event.type,
        failureTypes: types,
        snippet: snippetWindow(text, terms),
        ...(typeof event.at === "number" ? { at: event.at } : {}),
        updatedAt: summary.updatedAt,
      });
    }
  }
  return { version: 1, query: options.query ?? "", matches, scanned };
}

/** Keep a window around the first matching term before whitespace collapsing. */
function snippetWindow(text: string, terms: string[]): string {
  const collapsed = collapse(text);
  const lower = collapsed.toLowerCase();
  const hits = terms.map((term) => lower.indexOf(term)).filter((idx) => idx >= 0);
  if (hits.length === 0) return collapsed;
  const index = Math.min(...hits);
  if (collapsed.length <= 150) return collapsed;
  const start = Math.max(0, index - 40);
  const end = Math.min(collapsed.length, start + 140);
  return `${start > 0 ? "…" : ""}${collapsed.slice(start, end)}${end < collapsed.length ? "…" : ""}`;
}
