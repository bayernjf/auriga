import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  answerMatches,
  commandSucceeds,
  completed,
  fileContains,
  fileEquals,
  fileExists,
  gitUnchanged,
  hiddenTest,
} from "./asserts.js";
import { readVerdict, type CheckResult, type EvalCase, type EvalContext } from "./types.js";

/**
 * Declarative, serialisable eval-set format (v1). It is the external form of an
 * eval set — a SWE-bench-style "task + golden assertions" bundle that can live
 * outside the codebase and be audited independently of the prompt under test.
 */

export interface EvalSetFile {
  version: 1;
  cases: EvalCaseSpec[];
}

export interface EvalCaseSpec {
  name: string;
  goal: string;
  setup?: EvalSetupSpec;
  checks: EvalCheckSpec[];
}

export interface EvalSetupSpec {
  /** Files seeded into the case workspace before the run. */
  files?: Record<string, string>;
}

export type EvalCheckSpec =
  | { type: "completed" }
  | { type: "file_exists"; path: string }
  | { type: "file_equals"; path: string; expected: string }
  | { type: "file_contains"; path: string; needle: string }
  | { type: "answer_matches"; pattern: string }
  | { type: "command_succeeds"; command: string }
  | { type: "git_unchanged"; paths: string[] }
  | { type: "hidden_test"; path: string; content: string; command?: string };

/**
 * Relative paths a hidden test may be written to: plain segments only, so the
 * path needs no shell quoting and cannot escape the workspace.
 */
const SAFE_RELATIVE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

function isSafeRelativePath(x: unknown): x is string {
  return isNonEmptyString(x) && SAFE_RELATIVE_PATH.test(x) && !x.split("/").includes("..");
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isNonEmptyString(x: unknown): x is string {
  return typeof x === "string" && x.length > 0;
}

function isString(x: unknown): x is string {
  return typeof x === "string";
}

/** Fields that must be present and non-empty for each check type. */
const NON_EMPTY_FIELDS: Record<string, string[]> = {
  file_exists: ["path"],
  file_equals: ["path"],
  file_contains: ["path"],
  answer_matches: ["pattern"],
  command_succeeds: ["command"],
};

/** Fields that must be present (may be empty) for each check type. */
const STRING_FIELDS: Record<string, string[]> = {
  file_equals: ["expected"],
  file_contains: ["needle"],
};

const CHECK_TYPES = [
  "completed",
  "file_exists",
  "file_equals",
  "file_contains",
  "answer_matches",
  "command_succeeds",
  "git_unchanged",
  "hidden_test",
] as const;

function assertSpec(spec: unknown, where: string): asserts spec is EvalCaseSpec {
  if (!isRecord(spec)) throw new Error(`${where}: expected an object`);
  if (!isNonEmptyString(spec.name)) throw new Error(`${where}.name: expected a non-empty string`);
  if (!isNonEmptyString(spec.goal)) throw new Error(`${where}.goal: expected a non-empty string`);
  if (!Array.isArray(spec.checks) || spec.checks.length === 0) {
    throw new Error(`${where}.checks: expected a non-empty array`);
  }
  if (spec.setup !== undefined && !isRecord(spec.setup)) {
    throw new Error(`${where}.setup: expected an object`);
  }
  if (spec.setup !== undefined && spec.setup.files !== undefined && !isRecord(spec.setup.files)) {
    throw new Error(`${where}.setup.files: expected an object of path -> content`);
  }
}

function assertCheck(check: unknown, where: string): asserts check is EvalCheckSpec {
  if (!isRecord(check)) throw new Error(`${where}: expected an object`);
  const type = check.type;
  if (!isNonEmptyString(type) || !CHECK_TYPES.includes(type as (typeof CHECK_TYPES)[number])) {
    throw new Error(`${where}.type: expected one of ${CHECK_TYPES.join(", ")}`);
  }
  for (const field of NON_EMPTY_FIELDS[type] ?? []) {
    if (!isNonEmptyString(check[field])) {
      throw new Error(`${where}.${field}: expected a non-empty string`);
    }
  }
  for (const field of STRING_FIELDS[type] ?? []) {
    if (!isString(check[field])) {
      throw new Error(`${where}.${field}: expected a string`);
    }
  }
  // Validate the regex eagerly so a bad pattern fails at load, not mid-run.
  if (type === "answer_matches") {
    try {
      new RegExp(check.pattern as string);
    } catch (err) {
      throw new Error(`${where}.pattern: invalid regex: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (type === "git_unchanged") {
    const paths = check.paths;
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every(isNonEmptyString)) {
      throw new Error(`${where}.paths: expected a non-empty array of non-empty strings`);
    }
  }
  if (type === "hidden_test") {
    if (!isSafeRelativePath(check.path)) {
      throw new Error(`${where}.path: expected a safe relative path (plain segments, no "..")`);
    }
    if (!isNonEmptyString(check.content)) {
      throw new Error(`${where}.content: expected a non-empty string`);
    }
    if (check.command !== undefined && !isNonEmptyString(check.command)) {
      throw new Error(`${where}.command: expected a non-empty string`);
    }
  }
}

function compileSetup(spec: EvalSetupSpec | undefined, where: string): ((workspace: string) => void) | undefined {
  if (spec === undefined) return undefined;
  const files = spec.files ?? {};
  for (const [path, content] of Object.entries(files)) {
    if (!isString(content)) {
      throw new Error(`${where}.files.${path}: expected a string`);
    }
  }
  return (workspace: string): void => {
    for (const [path, content] of Object.entries(files)) {
      writeFileSync(join(workspace, path), content, "utf8");
    }
  };
}

function compileCheck(spec: EvalCheckSpec): (ctx: EvalContext) => CheckResult | Promise<CheckResult> {
  switch (spec.type) {
    case "completed":
      return completed;
    case "file_exists":
      return fileExists(spec.path);
    case "file_equals":
      return fileEquals(spec.path, spec.expected);
    case "file_contains":
      return fileContains(spec.path, spec.needle);
    case "answer_matches":
      return answerMatches(new RegExp(spec.pattern));
    case "command_succeeds":
      return commandSucceeds(spec.command);
    case "git_unchanged":
      return gitUnchanged(spec.paths);
    case "hidden_test": {
      const hidden: { path: string; content: string; command?: string } = { path: spec.path, content: spec.content };
      if (spec.command !== undefined) hidden.command = spec.command;
      return hiddenTest(hidden);
    }
  }
}

function compileCase(spec: EvalCaseSpec, index: number): EvalCase {
  const where = `cases[${index}]`;
  assertSpec(spec, where);
  const checkFns = spec.checks.map((c, i) => {
    assertCheck(c, `${where}.checks[${i}]`);
    return compileCheck(c);
  });
  const setup = compileSetup(spec.setup, `${where}.setup`);

  const check = async (ctx: EvalContext): Promise<CheckResult> => {
    for (const fn of checkFns) {
      const verdict = readVerdict(await fn(ctx));
      if (!verdict.passed) return verdict;
    }
    return true;
  };

  const result: EvalCase = { name: spec.name, goal: spec.goal, check };
  if (setup !== undefined) result.setup = setup;
  return result;
}

/** Parse an eval-set document into runnable cases, failing on any malformed part. */
export function parseEvalSet(text: string): EvalCase[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`eval set is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(data) || data.version !== 1) {
    throw new Error(`eval set: expected {"version": 1, "cases": [...]}`);
  }
  if (!Array.isArray(data.cases)) {
    throw new Error(`eval set.cases: expected an array`);
  }
  return data.cases.map((c, i) => compileCase(c as EvalCaseSpec, i));
}

/** Load an eval-set file from disk into runnable cases. */
export function loadEvalSet(path: string): EvalCase[] {
  return parseEvalSet(readFileSync(path, "utf8"));
}
