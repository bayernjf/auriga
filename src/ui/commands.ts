/**
 * Slash commands: the table the session help, the completion list and the
 * dispatcher all read, so a command cannot exist in one place and be missing
 * from another.
 */

import type { Theme } from "./theme.js";

export interface SlashCommand {
  /** Including the leading slash, e.g. `/model`. */
  name: string;
  /** Argument shape shown in help; empty when the command takes none. */
  args: string;
  summary: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "/help", args: "", summary: "list these commands" },
  { name: "/clear", args: "", summary: "clear the screen; the session is kept" },
  { name: "/new", args: "", summary: "start a new session; the current one stays on disk" },
  { name: "/model", args: "[alias]", summary: "show the catalog, or switch to an alias" },
  { name: "/cost", args: "", summary: "tokens used in this terminal" },
  { name: "/status", args: "", summary: "model, workspace, danger level, session, tokens" },
  { name: "/danger", args: "<0-3>", summary: "set the maximum tool danger level" },
  { name: "/plan", args: "", summary: "enter read-only plan mode" },
  { name: "/approve", args: "", summary: "approve the draft plan and leave plan mode" },
  { name: "/plan-status", args: "", summary: "show the current plan and step states" },
  { name: "/checkpoint", args: "", summary: "snapshot workspace and plan state" },
  { name: "/skill", args: "<name> [input]", summary: "invoke a skill explicitly (also /skill:<name>)" },
  { name: "/exit", args: "", summary: "quit (also /quit or Ctrl+C twice)" },
];

const COMMANDS = new Map(SLASH_COMMANDS.map((command) => [command.name, command]));

/** `/model foo` → `{name: "/model", args: ["foo"]}`; prose returns null. */
export function parseSlash(line: string): { name: string; args: string[] } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("/")) return null;
  const [head, ...rest] = trimmed.split(/\s+/);
  if (!head) return null;
  // `/skill:demo do the thing` is the explicit invocation form (AU-88).
  const skillForm = /^\/skill:([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(head);
  if (skillForm) return { name: "/skill", args: [skillForm[1]!, ...rest] };
  if (!COMMANDS.has(head)) {
    // `/usr/local/bin` is a path someone pasted, not a mistyped command: a
    // command name is one lowercase word, a path has more slashes.
    return head.includes("/", 1) || !/^\/[a-z][a-z-]*$/.test(head) ? null : { name: head, args: rest };
  }
  return { name: head, args: rest };
}

export function findCommand(name: string): SlashCommand | undefined {
  return COMMANDS.get(name);
}

/** Command names starting with `prefix`, for readline's tab completion. */
export function completeSlash(prefix: string): string[] {
  if (!prefix.startsWith("/")) return [];
  return [...COMMANDS.keys()].filter((name) => name.startsWith(prefix)).sort();
}

/** One completion result: replacement candidates plus the suffix they replace. */
export interface SlashCompletion {
  hits: string[];
  replace: string;
}

/** `/skill:<prefix>` → matching skill invocation tokens. */
export function completeSkillToken(typed: string, skills: readonly string[]): SlashCompletion | null {
  if (!typed.startsWith("/skill:") || typed.includes(" ")) return null;
  const prefix = typed.slice("/skill:".length);
  const hits = [...new Set(skills)]
    .filter((name) => name.startsWith(prefix))
    .sort()
    .map((name) => `/skill:${name}`);
  return { hits, replace: typed };
}

/**
 * First-argument completion for `/model` and `/skill`: `/model <alias>`,
 * `/skill <name>`. Arguments after the first one stay free text.
 */
export function completeCommandArg(
  typed: string,
  command: "/model" | "/skill",
  values: readonly string[],
): SlashCompletion | null {
  const head = `${command} `;
  if (!typed.startsWith(head)) return null;
  const arg = typed.slice(head.length);
  if (/\s/.test(arg)) return null;
  const hits = [...new Set(values)]
    .filter((value) => value.startsWith(arg))
    .sort()
    .map((value) => `${head}${value}`);
  return { hits, replace: typed };
}

/** The help body: usage column padded so the summaries line up. */
export function formatCommands(theme: Theme): string {
  const rows = SLASH_COMMANDS.map((command) => {
    const usage = `${command.name}${command.args === "" ? "" : ` ${command.args}`}`;
    return { usage, summary: command.summary };
  });
  const width = Math.max(...rows.map((row) => row.usage.length));
  return rows
    .map((row) => `  ${theme.style.bold(row.usage.padEnd(width))}  ${theme.style.dim(row.summary)}`)
    .join("\n");
}
