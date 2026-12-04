import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { EvalContext } from "./types.js";

/** All assistant text in the run, concatenated (for quoting assertions). */
export function assistantText(events: LogEvent[]): string {
  return events
    .filter((e): e is Extract<LogEvent, { type: "assistant" }> => e.type === "assistant")
    .map((e) => e.message.content)
    .join("\n");
}

/** The run terminated normally. */
export function completed({ term }: EvalContext): boolean {
  return term.reason === "completed";
}

/** A file exists in the case workspace. */
export function fileExists(name: string) {
  return ({ workspace }: EvalContext): boolean => existsSync(join(workspace, name));
}

/** A file exists and its trimmed content equals `expected`. */
export function fileEquals(name: string, expected: string) {
  return ({ workspace }: EvalContext): boolean => {
    const path = join(workspace, name);
    if (!existsSync(path)) return false;
    return readFileSync(path, "utf8").trim() === expected;
  };
}

/** A file exists and contains `needle`. */
export function fileContains(name: string, needle: string) {
  return ({ workspace }: EvalContext): boolean => {
    const path = join(workspace, name);
    if (!existsSync(path)) return false;
    return readFileSync(path, "utf8").includes(needle);
  };
}

/** The assistant's messages match `pattern` (evidence it actually read output). */
export function answerMatches(pattern: RegExp) {
  return ({ events }: EvalContext): boolean => pattern.test(assistantText(events));
}

/** A shell command exits 0 in the case workspace (real-codebase verification). */
export function commandSucceeds(command: string) {
  return ({ workspace }: EvalContext): boolean => {
    try {
      execFileSync(command, { cwd: workspace, shell: true, stdio: "ignore", timeout: 120_000 });
      return true;
    } catch {
      return false;
    }
  };
}
