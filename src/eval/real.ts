import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { EvalCase } from "./types.js";
import { hiddenTest, type HiddenTestSpec } from "./asserts.js";
import { readVerdict } from "./types.js";

/**
 * Real-task eval sets (design 16 §6, design 17 §7): each case checks out the
 * repository at the commit before a real fix, gives the agent the original
 * goal, then grades by (1) running the fixed test file from HEAD inside the
 * worktree and (2) requiring every changed path to be in `allowPaths` so the
 * agent cannot rewrite the yardstick.
 */

export interface RealCaseSpec {
  name: string;
  goal: string;
  baseCommit: string;
  /** The real fix commit this task is derived from (for the golden gate). */
  goldenCommit: string;
  testFile: string;
  timeoutSec: number;
  /** Optional per-case turn cap override (falls back to the CLI --max-turns). */
  maxTurns?: number;
  allowPaths: string[];
}

const SAFE_RELATIVE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isNonEmptyString(x: unknown): x is string {
  return typeof x === "string" && x.length > 0;
}

function assertSafeRelativePath(value: unknown, where: string): asserts value is string {
  if (!isNonEmptyString(value) || !SAFE_RELATIVE_PATH.test(value) || value.split("/").includes("..")) {
    throw new Error(`${where}: expected a safe relative path`);
  }
}

/** Parse and validate one `case.json` document. */
export function parseRealCase(data: unknown, where: string): RealCaseSpec {
  if (!isRecord(data)) throw new Error(`${where}: expected an object`);
  if (!isNonEmptyString(data.name)) throw new Error(`${where}.name: expected a non-empty string`);
  if (!isNonEmptyString(data.goal)) throw new Error(`${where}.goal: expected a non-empty string`);
  if (!isNonEmptyString(data.baseCommit)) throw new Error(`${where}.baseCommit: expected a non-empty string`);
  if (!isNonEmptyString(data.goldenCommit)) throw new Error(`${where}.goldenCommit: expected a non-empty string`);
  assertSafeRelativePath(data.testFile, `${where}.testFile`);
  if (typeof data.timeoutSec !== "number" || !Number.isFinite(data.timeoutSec) || data.timeoutSec <= 0) {
    throw new Error(`${where}.timeoutSec: expected a positive number`);
  }
  if (
    data.maxTurns !== undefined &&
    (typeof data.maxTurns !== "number" || !Number.isInteger(data.maxTurns) || data.maxTurns < 1)
  ) {
    throw new Error(`${where}.maxTurns: expected a positive integer`);
  }
  if (!Array.isArray(data.allowPaths) || data.allowPaths.length === 0) {
    throw new Error(`${where}.allowPaths: expected a non-empty array`);
  }
  data.allowPaths.forEach((p, i) => assertSafeRelativePath(p, `${where}.allowPaths[${i}]`));
  return {
    name: data.name,
    goal: data.goal,
    baseCommit: data.baseCommit,
    goldenCommit: data.goldenCommit,
    testFile: data.testFile,
    timeoutSec: data.timeoutSec,
    ...(data.maxTurns !== undefined ? { maxTurns: data.maxTurns as number } : {}),
    allowPaths: data.allowPaths as string[],
  };
}

/** Paths changed or added in a worktree relative to HEAD (`git status --porcelain`). */
export function changedPaths(workspace: string): string[] {
  const out = execFileSync("git", ["-C", workspace, "status", "--porcelain"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  const paths: string[] = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const raw = line.slice(3).trim();
    if (!raw) continue;
    // Untracked symlinks are harness-provided dependency links (node_modules),
    // not edits made by the agent; `node_modules/` in .gitignore does not cover
    // a symlink.
    if (line.startsWith("??") && !raw.includes(" -> ")) {
      try {
        if (lstatSync(join(workspace, raw.replace(/^"|"$/g, ""))).isSymbolicLink()) continue;
      } catch {
        // vanished between status and lstat; count it below
      }
    }
    // Rename/copy lines look like `old -> new`; both sides count as changed.
    for (const part of raw.includes(" -> ") ? raw.split(" -> ") : [raw]) {
      paths.push(part.replace(/^"|"$/g, ""));
    }
  }
  return paths;
}

/** True when a path equals an allowed file or lives under an allowed directory. */
export function pathAllowed(path: string, allowPaths: readonly string[]): boolean {
  return allowPaths.some((allowed) => {
    const prefix = allowed.endsWith("/") ? allowed : `${allowed}/`;
    return path === allowed || path.startsWith(prefix);
  });
}

export function changesAllowed(workspace: string, allowPaths: readonly string[]): boolean {
  return changedPaths(workspace).every((path) => pathAllowed(path, allowPaths));
}

function verifyCommit(repoPath: string, commit: string, where: string, field: string): void {
  try {
    execFileSync("git", ["-C", repoPath, "rev-parse", "--verify", `${commit}^{commit}`], {
      stdio: "ignore",
      timeout: 30_000,
    });
  } catch {
    throw new Error(`${where}.${field}: not a commit in ${repoPath}: ${commit}`);
  }
}

/** Load and validate the `case.json` specs without building runnable checks. */
export function loadRealCaseSpecs(dir: string, repoPath: string): RealCaseSpec[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`real eval set is not a directory: ${dir}`);
  }
  const caseDirs = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (caseDirs.length === 0) throw new Error(`real eval set has no cases: ${dir}`);

  const specs: RealCaseSpec[] = [];
  for (const caseDir of caseDirs) {
    const where = join(dir, caseDir, "case.json");
    if (!existsSync(where)) throw new Error(`${where}: missing case.json`);
    const spec = parseRealCase(JSON.parse(readFileSync(where, "utf8")) as unknown, where);
    verifyCommit(repoPath, spec.baseCommit, where, "baseCommit");
    verifyCommit(repoPath, spec.goldenCommit, where, "goldenCommit");
    try {
      execFileSync("git", ["-C", repoPath, "cat-file", "-e", `${spec.goldenCommit}:${spec.testFile}`], {
        stdio: "ignore",
        timeout: 30_000,
      });
    } catch {
      throw new Error(`${where}.testFile: not found at goldenCommit (${spec.goldenCommit}): ${spec.testFile}`);
    }
    specs.push(spec);
  }
  return specs;
}

/**
 * The hidden test spec for one real case, reading the fixed test as of the
 * golden commit. Reading HEAD would silently grade older fixes with tests
 * added by later features (the golden gate caught two such cases).
 */
export function realHiddenTestSpec(spec: RealCaseSpec, repoPath: string): HiddenTestSpec {
  const content = execFileSync("git", ["-C", repoPath, "show", `${spec.goldenCommit}:${spec.testFile}`], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    path: spec.testFile,
    content,
    command: `node_modules/.bin/vitest run ${spec.testFile}`,
    timeoutMs: spec.timeoutSec * 1000,
  };
}

/**
 * The goal shown to the agent for a real case. Grading rejects any changed
 * path outside `allowPaths`, so make that contract explicit in the prompt
 * unless the case author already stated it.
 */
export function realCaseGoal(spec: Pick<RealCaseSpec, "goal" | "allowPaths">): string {
  const alreadyScoped =
    /\bonly modify\b/i.test(spec.goal) &&
    /\bdo not modify\b/i.test(spec.goal) &&
    spec.allowPaths.every((p) => spec.goal.includes(p));
  if (alreadyScoped) return spec.goal;
  return `${spec.goal}\n\nScope: only modify these paths: ${spec.allowPaths.join(", ")}. Do not modify tests or any other files.`;
}

/** Load `evals/real/` (one subdirectory per case with `case.json`). */
export function loadRealEvalSet(dir: string, repoPath: string): EvalCase[] {
  const specs = loadRealCaseSpecs(dir, repoPath);
  const cases: EvalCase[] = [];
  for (const spec of specs) {
    const runTest = hiddenTest(realHiddenTestSpec(spec, repoPath));
    const result: EvalCase = {
      name: spec.name,
      goal: realCaseGoal(spec),
      repoRef: spec.baseCommit,
      timeoutMs: spec.timeoutSec * 1000,
      ...(spec.maxTurns !== undefined ? { maxTurns: spec.maxTurns } : {}),
      check: async (ctx) => {
        // Grade the diff before injecting the test file so the injected file
        // never counts as an unauthorised change.
        const changed = changedPaths(ctx.workspace);
        const disallowed = changed.filter((path) => !pathAllowed(path, spec.allowPaths));
        if (disallowed.length > 0) {
          return { passed: false, reason: `changed paths outside allowPaths: ${disallowed.join(", ")}` };
        }
        const verdict = readVerdict(await runTest(ctx));
        if (verdict.passed) return { passed: true };
        // Distinguish "never touched the repo" from "touched it and the test
        // still fails": the first is an abdication, the second a wrong fix.
        return {
          passed: false,
          reason:
            changed.length === 0
              ? `no changes in the workspace; hidden test ${spec.testFile} still fails`
              : (verdict.reason ?? `hidden test failed: ${spec.testFile}`),
          ...(verdict.detail !== undefined ? { detail: verdict.detail } : {}),
        };
      },
    };
    cases.push(result);
  }
  return cases;
}
