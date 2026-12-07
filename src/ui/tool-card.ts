import type { ToolCall, ToolResult } from "../types.js";
import type { Theme } from "./theme.js";

/**
 * One tool call as it appears in a session: a header while it runs, a result
 * line when it settles, and an optional body (a diff for write_file, a few
 * lines of output for a shell command).
 *
 * The card is presentation only. It never decides anything about a call, so a
 * wrong guess about a tool's arguments can at worst look odd — it can never
 * change what ran.
 */

const MAX_ARG_CHARS = 60;
const MAX_ERROR_CHARS = 200;

/** `path` for the file tools, `command` for the shell, the first string otherwise. */
export function summarizeArgs(call: ToolCall): string {
  const args = call.arguments;
  const named = ["command", "path", "file", "query", "url"].find((key) => typeof args[key] === "string");
  const firstString =
    named ??
    Object.keys(args)
      .sort()
      .find((key) => typeof args[key] === "string");
  if (firstString === undefined) return "";
  const value = String(args[firstString]).replace(/\s+/g, " ").trim();
  return value.length > MAX_ARG_CHARS ? `${value.slice(0, MAX_ARG_CHARS - 1)}…` : value;
}

/** `write_file(src/a.ts)` — the name in bold, the arguments dimmed. */
export function renderToolStart(call: ToolCall, theme: Theme): string {
  const { style, symbols } = theme;
  const args = summarizeArgs(call);
  return `${symbols.bullet} ${style.bold(call.name)}${style.dim(`(${args})`)}`;
}

export function formatElapsed(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.length > MAX_ERROR_CHARS ? `${line.slice(0, MAX_ERROR_CHARS - 1)}…` : line;
}

/** What a successful call did, in a few words: no output is repeated verbatim. */
function resultSummary(call: ToolCall, result: ToolResult): string {
  const output = result.output;
  switch (call.name) {
    case "read_file":
      return output === "" ? "empty file" : `${output.split("\n").length} line(s)`;
    case "read_dir":
      return output === "" ? "empty directory" : `${output.split("\n").length} entr(ies)`;
    case "run_shell":
      return output === "" ? "no output" : `${output.split("\n").length} line(s) of output`;
    default:
      return firstLine(output);
  }
}

/**
 * The result line under a tool header: a green tick or a red cross, what
 * happened, and how long it took. A truncated result says so.
 */
export function renderToolSettle(call: ToolCall, result: ToolResult, elapsedMs: number, theme: Theme): string {
  const { style, symbols } = theme;
  const elapsed = style.dim(formatElapsed(elapsedMs));
  if (!result.ok) {
    const reason = firstLine(result.error ?? result.output) || "failed";
    return `  ${style.red(symbols.fail)} ${style.red(reason)} ${elapsed}`;
  }
  const summary = resultSummary(call, result);
  const truncated = result.truncated ? style.dim(` ${symbols.ellipsis} truncated`) : "";
  const text = summary === "" ? "" : ` ${style.dim(summary)}`;
  return `  ${style.green(symbols.ok)}${text} ${elapsed}${truncated}`;
}

/** Indent an already-rendered block under a card so it reads as its body. */
export function indentBody(text: string): string {
  if (text === "") return "";
  return text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

/**
 * The first lines of a tool's output, dimmed: enough to see what a command
 * printed without flooding the session.
 */
export function renderOutputPreview(output: string, theme: Theme, maxLines = 6): string {
  const { style, symbols } = theme;
  const lines = output.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return "";
  const shown = lines.slice(0, maxLines);
  const body = shown.map((line) => style.dim(line.length > 200 ? `${line.slice(0, 199)}…` : line)).join("\n");
  const more = lines.length > maxLines ? `\n${style.dim(`${symbols.ellipsis} ${lines.length - maxLines} more line(s)`)}` : "";
  return indentBody(body + more);
}
