import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import type { ExecutionBackend } from "../src/execution/types.js";

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-run-shell-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("run_shell reliability", () => {
  it("bounds noisy output while keeping the head and tail", async () => {
    const cwd = makeDir();
    const result = await runShellTool.execute(
      { command: `node -e "process.stdout.write('a'.repeat(1000) + 'b'.repeat(400000) + 'c'.repeat(1000))"` },
      { cwd },
    );
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.output).toContain("[truncated:");
    expect(result.output.startsWith("a")).toBe(true);
    expect(result.output.endsWith("c")).toBe(true);
    expect(result.output.length).toBeLessThan(270_000);
  }, 30_000);

  it("kills descendant processes when the command times out", async () => {
    const cwd = makeDir();
    const marker = join(cwd, "orphan.txt");
    const result = await runShellTool.execute(
      {
        command: `MARKER=${JSON.stringify(marker)} node -e 'setTimeout(() => require("fs").writeFileSync(process.env.MARKER, "orphan"), 900)' & wait`,
        timeoutMs: 100,
      },
      { cwd },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("timed out after 100ms");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  it("kills descendant processes when aborted", async () => {
    const cwd = makeDir();
    const marker = join(cwd, "aborted-orphan.txt");
    const controller = new AbortController();
    const pending = runShellTool.execute(
      {
        command: `MARKER=${JSON.stringify(marker)} node -e 'setTimeout(() => require("fs").writeFileSync(process.env.MARKER, "orphan"), 900)' & wait`,
      },
      { cwd, signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 100);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.error).toBe("aborted by user");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  it("rejects invalid timeout values before spawning", async () => {
    const cwd = makeDir();
    for (const timeoutMs of [0, -1, 1.5, 600_001, "soon"]) {
      const result = await runShellTool.execute({ command: "echo should-not-run", timeoutMs }, { cwd });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("timeoutMs must be an integer");
    }
  });
});

describe("run_shell timeout guidance (AU-158)", () => {
  function stubTimeoutBackend(timeoutMs: number) {
    return {
      id: "local",
      capabilities: { exec: true },
      async exec() {
        return {
          ok: false,
          output: "partial stdout before timeout",
          truncated: false,
          error: `command timed out after ${timeoutMs}ms`,
        };
      },
    } as unknown as ExecutionBackend;
  }

  it("explains default timeoutMs on timeout and keeps partial output", async () => {
    const cwd = makeDir();
    const result = await runShellTool.execute(
      { command: "npm test" },
      { cwd, backend: stubTimeoutBackend(30_000) },
    );
    expect(result.ok).toBe(false);
    expect(result.output).toBe("partial stdout before timeout");
    expect(result.error).toContain("timed out after 30000ms");
    expect(result.error).toContain("default timeoutMs=30000");
    expect(result.error).toContain("180000");
    expect(runShellTool.description).toContain("Default timeout is 30s");
  });

  it("does not append the default-timeout hint when the caller set an explicit timeoutMs", async () => {
    const cwd = makeDir();
    const result = await runShellTool.execute(
      { command: "npm test", timeoutMs: 180_000 },
      { cwd, backend: stubTimeoutBackend(180_000) },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe("command timed out after 180000ms");
  });
});
