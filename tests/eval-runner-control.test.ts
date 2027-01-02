import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInfrastructureError, isRetryableError, runEvalSet, type EvalRun, type RunCase } from "../src/eval/runner.js";
import type { EvalCase } from "../src/eval/eval-set.js";
import type { Termination } from "../src/types.js";

const completed: Termination = { reason: "completed", turns: 1, lastOutput: "ok" };
const cases: EvalCase[] = [{ name: "only", goal: "go", check: (ctx) => ctx.term.reason === "completed" }];

function workspaceDirs(): { make: (name: string) => string; cleanup: (dir: string) => void; made: string[] } {
  const made: string[] = [];
  return {
    made,
    make: () => {
      const dir = mkdtempSync(join(tmpdir(), "auriga-runner-"));
      made.push(dir);
      return dir;
    },
    cleanup: (dir) => rmSync(dir, { recursive: true, force: true }),
  };
}

const okRun: RunCase = async () => ({ term: completed, events: [], elapsedMs: 5 });

describe("isRetryableError", () => {
  it("retries infrastructure-looking failures only", () => {
    expect(isRetryableError({ reason: "error", turns: 3, lastOutput: "fetch failed" })).toBe(true);
    expect(isRetryableError({ reason: "error", turns: 3, lastOutput: "model request failed: 503" })).toBe(true);
    expect(isRetryableError({ reason: "error", turns: 3, lastOutput: "model request failed: 429 rate limited" })).toBe(true);
    expect(
      isRetryableError({
        reason: "error",
        turns: 3,
        lastOutput: "model request failed: 429 今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次",
      }),
    ).toBe(false);
    expect(isRetryableError({ reason: "error", turns: 3, lastOutput: "tool not allowed: foo" })).toBe(false);
    expect(isRetryableError({ reason: "max_turns", turns: 50, lastOutput: "fetch failed" })).toBe(false);
    expect(isRetryableError(completed)).toBe(false);
  });
});

describe("isInfrastructureError", () => {
  it("separates model/transport/runner failures from task outcomes", () => {
    expect(isInfrastructureError({ reason: "error", turns: 3, lastOutput: "model request failed: 500 upstream" })).toBe(true);
    expect(
      isInfrastructureError({
        reason: "error",
        turns: 3,
        lastOutput: "model request failed: 429 今日文本额度已用完，当前处于限速模式：每 5 分钟可请求 1 次",
      }),
    ).toBe(true);
    expect(isInfrastructureError({ reason: "error", turns: 1, lastOutput: "ModelTimeoutError: model first response timed out after 600000ms" })).toBe(true);
    expect(isInfrastructureError({ reason: "error", turns: 0, lastOutput: "no termination event in abc.jsonl (exit 137)" })).toBe(true);
    expect(isInfrastructureError({ reason: "error", turns: 0, lastOutput: "log unreadable (exit 1): boom" })).toBe(true);
    expect(isInfrastructureError({ reason: "error", turns: 1, lastOutput: "tool not allowed: foo" })).toBe(false);
    expect(isInfrastructureError({ reason: "error", turns: 0, lastOutput: "prompt blocked by UserPromptSubmit hook" })).toBe(false);
    expect(isInfrastructureError({ reason: "max_turns", turns: 50, lastOutput: "model request failed: 500" })).toBe(false);
    expect(isInfrastructureError(completed)).toBe(false);
  });
});

describe("runEvalSet cost and control", () => {
  it("records one attempt and no timeout by default", async () => {
    const ws = workspaceDirs();
    const summary = await runEvalSet(cases, okRun, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });
    expect(summary.results[0]).toMatchObject({ passed: true, attempts: 1, timedOut: false });
  });

  it("passes a per-case maxTurns override to the run callback and records it", async () => {
    const ws = workspaceDirs();
    let seen: number | undefined;
    const capped: EvalCase[] = [{ name: "long", goal: "go", maxTurns: 7, check: () => true }];
    const run: RunCase = async (_goal, _workspace, _signal, options) => {
      seen = options?.maxTurns;
      return { term: completed, events: [], elapsedMs: 5 };
    };
    const summary = await runEvalSet(capped, run, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });
    expect(seen).toBe(7);
    expect(summary.results[0]).toMatchObject({ passed: true, maxTurns: 7 });
  });

  it("aborts a case that exceeds the timeout and records it as failed", async () => {
    const ws = workspaceDirs();
    let aborted = false;
    const hanging: RunCase = (_goal, _workspace, signal) =>
      new Promise<EvalRun>((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ term: { reason: "aborted", turns: 0, lastOutput: "aborted" }, events: [], elapsedMs: 1 });
        });
      });

    const summary = await runEvalSet(cases, hanging, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      caseTimeoutMs: 20,
    });

    expect(aborted).toBe(true);
    expect(summary.results[0]).toMatchObject({ passed: false, timedOut: true });
  });

  it("uses the case timeout when no explicit override is given", async () => {
    const ws = workspaceDirs();
    let aborted = false;
    const hanging: RunCase = (_goal, _workspace, signal) =>
      new Promise<EvalRun>((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ term: { reason: "aborted", turns: 0, lastOutput: "aborted" }, events: [], elapsedMs: 1 });
        });
      });
    const ownTimeout: EvalCase[] = [{ name: "own", goal: "go", timeoutMs: 20, check: () => true }];

    const summary = await runEvalSet(ownTimeout, hanging, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      caseTimeoutMs: 5000,
    });

    expect(aborted).toBe(true);
    expect(summary.results[0]).toMatchObject({ passed: false, timedOut: true });
  });

  it("lets an explicit timeout override take precedence over the case timeout", async () => {
    const ws = workspaceDirs();
    let aborted = false;
    const hanging: RunCase = (_goal, _workspace, signal) =>
      new Promise<EvalRun>((resolve) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ term: { reason: "aborted", turns: 0, lastOutput: "aborted" }, events: [], elapsedMs: 1 });
        });
      });
    const ownTimeout: EvalCase[] = [{ name: "own", goal: "go", timeoutMs: 5000, check: () => true }];

    const summary = await runEvalSet(ownTimeout, hanging, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      caseTimeoutMs: 6000,
      caseTimeoutOverrideMs: 20,
    });

    expect(aborted).toBe(true);
    expect(summary.results[0]).toMatchObject({ passed: false, timedOut: true });
  });

  it("retries a retryable error on a fresh workspace and keeps the successful attempt", async () => {
    const ws = workspaceDirs();
    let calls = 0;
    const flaky: RunCase = async () => {
      calls += 1;
      if (calls === 1) {
        return { term: { reason: "error", turns: 2, lastOutput: "fetch failed" }, events: [], elapsedMs: 1 };
      }
      return { term: completed, events: [], elapsedMs: 2 };
    };

    const summary = await runEvalSet(cases, flaky, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      retries: 1,
    });

    expect(calls).toBe(2);
    expect(ws.made).toHaveLength(2); // a retry never inherits the previous attempt's files
    expect(summary.results[0]).toMatchObject({ passed: true, attempts: 2, timedOut: false });
  });

  it("does not retry a real failure", async () => {
    const ws = workspaceDirs();
    let calls = 0;
    const denied: RunCase = async () => {
      calls += 1;
      return { term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" }, events: [], elapsedMs: 1 };
    };

    const summary = await runEvalSet(cases, denied, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      retries: 3,
    });

    expect(calls).toBe(1);
    expect(summary.results[0]).toMatchObject({ passed: false, attempts: 1 });
  });

  it("gives up after the retry budget is spent", async () => {
    const ws = workspaceDirs();
    let calls = 0;
    const alwaysFlaky: RunCase = async () => {
      calls += 1;
      return { term: { reason: "error", turns: 1, lastOutput: "fetch failed" }, events: [], elapsedMs: 1 };
    };

    const summary = await runEvalSet(cases, alwaysFlaky, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      retries: 2,
    });

    expect(calls).toBe(3);
    expect(summary.results[0]).toMatchObject({ passed: false, attempts: 3 });
  });

  it("honours a custom retry predicate", async () => {
    const ws = workspaceDirs();
    let calls = 0;
    const run: RunCase = async () => {
      calls += 1;
      return { term: { reason: "error", turns: 1, lastOutput: "whatever" }, events: [], elapsedMs: 1 };
    };
    await runEvalSet(cases, run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      retries: 1,
      retryable: (term) => term.reason === "error",
    });
    expect(calls).toBe(2);
  });

  it("aggregates token usage and falls back to the termination's usage", async () => {
    const ws = workspaceDirs();
    const two: EvalCase[] = [
      { name: "a", goal: "a", check: () => true },
      { name: "b", goal: "b", check: () => true },
    ];
    const run: RunCase = async (goal) =>
      goal === "a"
        ? { term: completed, events: [], elapsedMs: 1, usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } }
        : {
            term: { ...completed, usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 } },
            events: [],
            elapsedMs: 1,
          };

    const summary = await runEvalSet(two, run, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });
    expect(summary.totalUsage).toEqual({ promptTokens: 15, completionTokens: 3, totalTokens: 18 });
  });

  it("records a passing check separately from an infrastructure error and counts it", async () => {
    const ws = workspaceDirs();
    const alwaysPass: EvalCase[] = [{ name: "passed-despite-error", goal: "go", check: () => true }];
    const errored: RunCase = async () => ({
      term: { reason: "error", turns: 14, lastOutput: "model request failed: 500 upstream" },
      events: [],
      elapsedMs: 100,
    });
    const summary = await runEvalSet(alwaysPass, errored, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });
    expect(summary.results[0]).toMatchObject({
      passed: true,
      reason: "error",
      terminationReason: "error",
      infraError: true,
      attempts: 1,
    });
    expect(summary.infraErrors).toBe(1);
  });

  it("keeps task failures without an infrastructure flag", async () => {
    const ws = workspaceDirs();
    const denied: RunCase = async () => ({
      term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" },
      events: [],
      elapsedMs: 1,
    });
    const summary = await runEvalSet(cases, denied, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });
    expect(summary.results[0]).toMatchObject({ passed: false, terminationReason: "error", reason: "error" });
    expect(summary.results[0]).not.toHaveProperty("infraError");
    expect(summary).not.toHaveProperty("infraErrors");
  });

  it("marks a sampled result when any sample hit an infrastructure error", async () => {
    const ws = workspaceDirs();
    let calls = 0;
    const run: RunCase = async () => {
      calls += 1;
      if (calls === 2) {
        return { term: { reason: "error", turns: 1, lastOutput: "model request failed: 500 upstream" }, events: [], elapsedMs: 1 };
      }
      return { term: completed, events: [], elapsedMs: 1 };
    };
    const alwaysPass: EvalCase[] = [{ name: "a", goal: "go", check: () => true }];
    const summary = await runEvalSet(alwaysPass, run, {
      makeWorkspace: ws.make,
      cleanupWorkspace: ws.cleanup,
      runs: 3,
    });
    expect(summary.results[0]).toMatchObject({ passed: true, passRate: 1, infraError: true, terminationReason: "error" });
    expect(summary.infraErrors).toBe(1);
    expect(summary.results[0]?.samples?.filter((s) => s.infraError)).toHaveLength(1);
  });

  it("leaves totalUsage absent when nothing reported usage", async () => {
    const ws = workspaceDirs();
    const summary = await runEvalSet(cases, okRun, { makeWorkspace: ws.make, cleanupWorkspace: ws.cleanup });
    expect(summary.totalUsage).toBeUndefined();
  });
});
