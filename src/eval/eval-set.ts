import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";

/**
 * Everything a case can assert on: how the run ended, its full event log, and
 * the isolated workspace it ran in. Workspace assertions are what make the set
 * independent — "the agent said done" is not evidence that a file was written
 * (ADR-0008 gate: "eval independent").
 */
export interface EvalContext {
  term: Termination;
  events: LogEvent[];
  workspace: string;
}

/**
 * A fixed, independent task. `setup` seeds the workspace; `check` decides pass
 * from observable outcomes only, never from the model's self-report.
 */
export interface EvalCase {
  name: string;
  goal: string;
  setup?(workspace: string): void;
  check(ctx: EvalContext): boolean | Promise<boolean>;
}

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

function seed(file: string, content: string): (workspace: string) => void {
  return (workspace: string): void => {
    writeFileSync(join(workspace, file), content, "utf8");
  };
}

/**
 * Starter set covering the three built-in tools with real side-effect asserts:
 * a read must quote seeded content, a write must land on disk, a shell run must
 * report a real version string, and a round-trip must keep both edits.
 */
export const BASELINE_EVAL_SET: EvalCase[] = [
  {
    name: "read-file",
    goal: "Read README.md in the current directory and quote its exact contents.",
    setup: seed("README.md", "auriga eval marker: 0xA17\n"),
    check: (ctx) => completed(ctx) && answerMatches(/0xA17/)(ctx),
  },
  {
    name: "write-file",
    goal: "Create a file named eval.txt in the current directory containing exactly the text ok.",
    check: fileEquals("eval.txt", "ok"),
  },
  {
    name: "run-shell",
    goal: "Run `node --version` and report the exact version string it prints.",
    check: (ctx) => completed(ctx) && answerMatches(/v\d+\.\d+\.\d+/)(ctx),
  },
  {
    name: "read-after-write",
    goal: "Append the line `done` to roundtrip.txt in the current directory, then read the file back and report both lines.",
    setup: seed("roundtrip.txt", "seed\n"),
    check: (ctx) => fileContains("roundtrip.txt", "seed")(ctx) && fileContains("roundtrip.txt", "done")(ctx),
  },
];
