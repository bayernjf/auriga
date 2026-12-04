import { describe, it, expect, afterEach } from "vitest";
import { existsSync, rmSync } from "node:fs";
import { runEvalSet } from "../src/eval/runner.js";
import { loadEvalSet } from "../src/eval/load.js";
import { commandSucceeds } from "../src/eval/asserts.js";
import type { EvalCase } from "../src/eval/eval-set.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("command_succeeds assert", () => {
  it("passes when the command exits 0 and fails otherwise", async () => {
    const ok = commandSucceeds("true")({ workspace: process.cwd(), term: { reason: "completed", turns: 1, lastOutput: "" }, events: [] });
    expect(ok).toBe(true);
    const fail = commandSucceeds("false")({ workspace: process.cwd(), term: { reason: "completed", turns: 1, lastOutput: "" }, events: [] });
    expect(fail).toBe(false);
  });
});

describe("real-repo workspace", () => {
  it("checks out a git worktree and runs a case against it", async () => {
    // Use this very repo as the source; assert a file that exists at HEAD.
    const cases: EvalCase[] = loadEvalSet("./evals/auriga.json");
    expect(cases.length).toBeGreaterThan(0);

    const workspacePaths: string[] = [];
    const summary = await runEvalSet(
      [cases[0]!], // edit-tool-description: needs a real worktree to even exist
      async (_goal, workspace) => {
        workspacePaths.push(workspace);
        return { term: { reason: "completed", turns: 1, lastOutput: "" }, events: [], elapsedMs: 1 };
      },
      { repo: { path: process.cwd(), linkDirs: ["node_modules"] } },
    );

    expect(workspacePaths).toHaveLength(1);
    expect(existsSync(workspacePaths[0]!)).toBe(false); // cleaned up after run
    // The case itself: read-file.ts exists in the checkout, so a no-op run still
    // satisfies file_exists-style checks only; the description check needs the edit.
    expect(summary.results[0]).toBeDefined();
    tmpDirs.push(...workspacePaths);
  });
});
