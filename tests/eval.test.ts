import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  getBaselineEvalSet,
  answerMatches,
  assistantText,
  completed,
  fileContains,
  fileEquals,
  fileExists,
  type EvalCase,
} from "../src/eval/eval-set.js";
import { compareEval, runEvalSet, type EvalRun, type RunCase } from "../src/eval/runner.js";
import type { LogEvent } from "../src/log/events.js";

const workspaces: string[] = [];

function makeWorkspace(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `auriga-eval-test-${name}-`));
  workspaces.push(dir);
  return dir;
}

const noCleanup = (): void => {};

afterAll(() => {
  for (const dir of workspaces) rmSync(dir, { recursive: true, force: true });
});

function completedRun(events: LogEvent[] = [], turns = 1, elapsedMs = 5): EvalRun {
  return { term: { reason: "completed", turns, lastOutput: "" }, events, elapsedMs };
}

describe("baseline eval set", () => {
  it("ships cases that assert side effects, not just termination", () => {
    expect(getBaselineEvalSet().length).toBeGreaterThanOrEqual(4);
    for (const c of getBaselineEvalSet()) {
      expect(c.name).toBeTruthy();
      expect(c.goal).toBeTruthy();
      expect(typeof c.check).toBe("function");
    }
    const names = getBaselineEvalSet().map((c) => c.name);
    expect(names).toContain("write-file");
    expect(names).toContain("read-after-write");
  });

  it("seeds a workspace for cases that need pre-existing files", () => {
    const setupNames = getBaselineEvalSet().filter((c) => c.setup !== undefined).map((c) => c.name);
    expect(setupNames).toContain("read-file");
    expect(setupNames).toContain("read-after-write");
  });
});

describe("assertion helpers", () => {
  it("fileEquals requires the file to exist with matching content", () => {
    const dir = makeWorkspace("equals");
    const ctx = { term: { reason: "completed" as const, turns: 1, lastOutput: "" }, events: [], workspace: dir };
    expect(fileEquals("eval.txt", "ok")(ctx)).toBe(false);
    writeFileSync(join(dir, "eval.txt"), "ok\n");
    expect(fileEquals("eval.txt", "ok")(ctx)).toBe(true);
    expect(fileEquals("eval.txt", "nope")(ctx)).toBe(false);
  });

  it("fileContains and fileExists inspect the workspace", () => {
    const dir = makeWorkspace("contains");
    const ctx = { term: { reason: "completed" as const, turns: 1, lastOutput: "" }, events: [], workspace: dir };
    writeFileSync(join(dir, "a.txt"), "seed\ndone\n");
    expect(fileExists("a.txt")(ctx)).toBe(true);
    expect(fileContains("a.txt", "done")(ctx)).toBe(true);
    expect(fileContains("missing.txt", "done")(ctx)).toBe(false);
  });

  it("answerMatches reads concatenated assistant text", () => {
    const events: LogEvent[] = [
      { type: "assistant", message: { role: "assistant", content: "first" } },
      { type: "assistant", message: { role: "assistant", content: "marker 0xA17" } },
    ];
    const ctx = { term: { reason: "completed" as const, turns: 2, lastOutput: "marker 0xA17" }, events, workspace: "/tmp" };
    expect(answerMatches(/0xA17/)(ctx)).toBe(true);
    expect(answerMatches(/0xBEEF/)(ctx)).toBe(false);
    expect(assistantText(events)).toBe("first\nmarker 0xA17");
  });

  it("completed only accepts a normal termination", () => {
    const base = { events: [], workspace: "/tmp" };
    expect(completed({ ...base, term: { reason: "completed", turns: 1, lastOutput: "" } })).toBe(true);
    expect(completed({ ...base, term: { reason: "max_turns", turns: 1, lastOutput: "" } })).toBe(false);
  });
});

describe("runEvalSet with side-effect assertions", () => {
  it("passes only when the file was actually written", async () => {
    const cases: EvalCase[] = [{ name: "write", goal: "write it", check: fileEquals("eval.txt", "ok") }];
    const liar: RunCase = async () => completedRun();
    const writer: RunCase = async (_goal, workspace) => {
      writeFileSync(join(workspace, "eval.txt"), "ok\n");
      return completedRun();
    };

    const claimedOnly = await runEvalSet(cases, liar, { makeWorkspace, cleanupWorkspace: noCleanup });
    expect(claimedOnly.passRate).toBe(0);

    const real = await runEvalSet(cases, writer, { makeWorkspace, cleanupWorkspace: noCleanup });
    expect(real.passRate).toBe(1);
  });

  it("gives each case its own isolated workspace", async () => {
    const seen: string[] = [];
    const cases: EvalCase[] = [
      { name: "a", goal: "ga", check: ({ workspace }) => existsSync(join(workspace, "leak.txt")) },
      { name: "b", goal: "gb", check: ({ workspace }) => !existsSync(join(workspace, "leak.txt")) },
    ];
    const run: RunCase = async (goal, workspace) => {
      seen.push(workspace);
      if (goal === "ga") writeFileSync(join(workspace, "leak.txt"), "x");
      return completedRun();
    };

    const summary = await runEvalSet(cases, run, { makeWorkspace, cleanupWorkspace: noCleanup });
    expect(seen[0]).not.toBe(seen[1]);
    expect(summary.passRate).toBe(1);
  });

  it("runs setup before the case and aggregates cost", async () => {
    const seeded: string[] = [];
    const cases: EvalCase[] = [
      {
        name: "seeded",
        goal: "read it",
        setup: (ws) => writeFileSync(join(ws, "seed.txt"), "hello"),
        check: fileContains("seed.txt", "hello"),
      },
      { name: "second", goal: "done", check: () => true },
    ];
    const run: RunCase = async (_goal, ws) => {
      const path = join(ws, "seed.txt");
      if (existsSync(path)) seeded.push(readFileSync(path, "utf8"));
      return completedRun([], 2, 7);
    };

    const summary = await runEvalSet(cases, run, { makeWorkspace, cleanupWorkspace: noCleanup });
    expect(seeded).toEqual(["hello"]);
    expect(summary.passRate).toBe(1);
    expect(summary.totalTurns).toBe(4);
    expect(summary.totalElapsedMs).toBe(14);
  });

  it("cleans up the workspace even when a check throws", async () => {
    const removed: string[] = [];
    const cases: EvalCase[] = [
      {
        name: "boom",
        goal: "g",
        check: () => {
          throw new Error("boom");
        },
      },
    ];
    const run: RunCase = async () => completedRun();
    await expect(
      runEvalSet(cases, run, {
        makeWorkspace,
        cleanupWorkspace: (dir) => removed.push(dir),
      }),
    ).rejects.toThrow("boom");
    expect(removed).toHaveLength(1);
  });

  it("returns a zero pass rate for an empty set", async () => {
    const summary = await runEvalSet([], async () => completedRun());
    expect(summary.passRate).toBe(0);
    expect(summary.results).toEqual([]);
  });
});

describe("compareEval", () => {
  it("computes pass-rate and cost deltas between baseline and candidate", async () => {
    const cases: EvalCase[] = [{ name: "a", goal: "g", check: () => true }];
    const run: RunCase = async () => completedRun([], 2, 10);
    const baseline = await runEvalSet(cases, run, { makeWorkspace, cleanupWorkspace: noCleanup });

    const candidate = { passRate: 1, totalTurns: 6, totalElapsedMs: 50, results: baseline.results };
    const diff = compareEval(baseline, candidate);
    expect(diff.passRateDelta).toBeCloseTo(0);
    expect(diff.turnsDelta).toBe(4);
    expect(diff.elapsedMsDelta).toBe(40);
  });
});
