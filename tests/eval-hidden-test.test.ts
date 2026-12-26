import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHiddenTest } from "../src/eval/asserts.js";
import { runEvalSet } from "../src/eval/runner.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "auriga-hidden-test-"));
}

describe("hidden test diagnostics", () => {
  it("captures exit code and stderr/stdout tail on failure and removes the injected file", () => {
    const ws = tempDir();
    try {
      const outcome = runHiddenTest(
        {
          path: "tests/hidden-x.test.ts",
          content: "// injected",
          command: `node -e "console.log('stdout-marker'); console.error('boom-detail'); process.exit(3)"`,
          timeoutMs: 5_000,
        },
        ws,
      );
      expect(outcome.passed).toBe(false);
      expect(outcome.reason).toBe("hidden test failed: tests/hidden-x.test.ts");
      expect(outcome.detail).toContain("exit=3");
      expect(outcome.detail).toContain("boom-detail");
      expect(outcome.detail).toContain("stdout-marker");
      expect(existsSync(join(ws, "tests/hidden-x.test.ts"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("names a timeout with its duration", () => {
    const ws = tempDir();
    try {
      const outcome = runHiddenTest(
        {
          path: "tests/hidden-timeout.test.ts",
          content: "// injected",
          command: `node -e "setTimeout(() => {}, 1000)"`,
          timeoutMs: 100,
        },
        ws,
      );
      expect(outcome.passed).toBe(false);
      expect(outcome.reason).toBe("hidden test timed out after 100ms: tests/hidden-timeout.test.ts");
      expect(outcome.detail).toContain("timed out after 100ms");
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("carries check detail into the eval result", async () => {
    const summary = await runEvalSet(
      [
        {
          name: "detail-case",
          goal: "g",
          check: () => ({ passed: false, reason: "hidden test failed: tests/x.test.ts", detail: "boom" }),
        },
      ],
      async () => ({ term: { reason: "completed" as const, turns: 1, lastOutput: "" }, events: [], elapsedMs: 1 }),
    );
    expect(summary.results[0]).toMatchObject({
      passed: false,
      reason: "hidden test failed: tests/x.test.ts",
      detail: "boom",
    });
  });
});
