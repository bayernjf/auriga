import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { truncateOutput, DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { resolveWithinCwd } from "../src/tools/path.js";
import { readFileTool } from "../src/tools/builtin/read-file.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import type { Tool, ToolResult } from "../src/types.js";

const tmpDirs: string[] = [];
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "auriga-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("truncateOutput", () => {
  it("keeps short text unchanged", () => {
    const r = truncateOutput("hello", 8000);
    expect(r).toEqual({ output: "hello", truncated: false });
  });

  it("keeps head and tail with a marker for long text", () => {
    const text = "a".repeat(100);
    const r = truncateOutput(text, 10); // 40 chars budget
    expect(r.truncated).toBe(true);
    expect(r.output).toContain("[truncated:");
    expect(r.output.startsWith("a")).toBe(true);
    expect(r.output.endsWith("a")).toBe(true);
    expect(r.output.length).toBeLessThan(100);
  });
});

describe("resolveWithinCwd", () => {
  it("allows paths inside cwd", () => {
    expect(resolveWithinCwd("/work", "a/b.txt")).toBe("/work/a/b.txt");
  });

  it("blocks escapes", () => {
    expect(resolveWithinCwd("/work", "../etc/passwd")).toBeNull();
    expect(resolveWithinCwd("/work", "..")).toBeNull();
  });
});

describe("builtin tools", () => {
  it("writes then reads a file round trip", async () => {
    const cwd = await makeTmpDir();
    const write = await writeFileTool.execute({ path: "sub/hello.txt", content: "hi auriga" }, { cwd });
    expect(write.ok).toBe(true);
    const read = await readFileTool.execute({ path: "sub/hello.txt" }, { cwd });
    expect(read.ok).toBe(true);
    expect(read.output).toBe("hi auriga");
  });

  it("rejects reading outside cwd", async () => {
    const cwd = await makeTmpDir();
    const read = await readFileTool.execute({ path: "../secret.txt" }, { cwd });
    expect(read.ok).toBe(false);
    expect(read.error).toContain("outside cwd");
  });

  it("runs a shell command", async () => {
    const cwd = await makeTmpDir();
    const r = await runShellTool.execute({ command: "echo hello" }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("hello");
  });
});

describe("DefaultToolExecutor", () => {
  it("truncates a long tool output and rejects unknown tools", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "big.txt"), "x".repeat(1000));
    const registry = new MapToolRegistry();
    registry.register(readFileTool);
    const executor = new DefaultToolExecutor(registry, 10); // 40 char budget
    const r = await executor.run({ id: "1", name: "read_file", arguments: { path: "big.txt" } }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.truncated).toBe(true);
    expect(r.output).toContain("[truncated:");

    const unknown = await executor.run({ id: "2", name: "nope", arguments: {} }, { cwd });
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain("unknown tool");
  });

  it("fails a hanging tool at the executor default and aborts its signal", async () => {
    const cwd = await makeTmpDir();
    let seen: AbortSignal | undefined;
    const hanging: Tool = {
      name: "hang",
      description: "never settles",
      inputSchema: { type: "object" },
      execute(_input, ctx): Promise<ToolResult> {
        seen = ctx.signal;
        return new Promise<ToolResult>(() => {});
      },
    };
    const registry = new MapToolRegistry();
    registry.register(hanging);
    const executor = new DefaultToolExecutor(registry, 8000, undefined, undefined, 25);

    const started = Date.now();
    const r = await executor.run({ id: "1", name: "hang", arguments: {} }, { cwd });
    expect(r).toEqual({ ok: false, output: "", truncated: false, error: 'tool "hang" timed out after 25ms' });
    expect(seen?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("lets a tool timeoutMs override the executor default in both directions", async () => {
    const cwd = await makeTmpDir();
    const quick: Tool = {
      name: "hangs_fast",
      description: "hangs with a short per-tool timeout",
      inputSchema: { type: "object" },
      timeoutMs: 25,
      execute: () => new Promise<ToolResult>(() => {}),
    };
    const slow: Tool = {
      name: "takes_a_moment",
      description: "outlives a tiny executor default",
      inputSchema: { type: "object" },
      timeoutMs: 500,
      async execute(): Promise<ToolResult> {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, output: "done", truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(quick);
    registry.register(slow);

    const bounded = new DefaultToolExecutor(registry, 8000, undefined, undefined, 10_000);
    const timedOut = await bounded.run({ id: "1", name: "hangs_fast", arguments: {} }, { cwd });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error).toBe('tool "hangs_fast" timed out after 25ms');

    const tinyDefault = new DefaultToolExecutor(registry, 8000, undefined, undefined, 5);
    const completed = await tinyDefault.run({ id: "2", name: "takes_a_moment", arguments: {} }, { cwd });
    expect(completed).toEqual({ ok: true, output: "done", truncated: false });
  });

  it("lets timeoutMs 0 opt a self-timed tool out of the executor guard", async () => {
    const cwd = await makeTmpDir();
    const selfTimed: Tool = {
      name: "self_timed",
      description: "owns its own deadline",
      inputSchema: { type: "object" },
      timeoutMs: 0,
      async execute(): Promise<ToolResult> {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { ok: true, output: "finished", truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(selfTimed);
    const executor = new DefaultToolExecutor(registry, 8000, undefined, undefined, 5);

    const r = await executor.run({ id: "1", name: "self_timed", arguments: {} }, { cwd });
    expect(r).toEqual({ ok: true, output: "finished", truncated: false });
    expect(runShellTool.timeoutMs).toBe(0);
  });

  it("propagates a parent abort into the signal wrapped tools receive", async () => {
    const cwd = await makeTmpDir();
    const parent = new AbortController();
    let seen: AbortSignal | undefined;
    const waiting: Tool = {
      name: "wait",
      description: "waits for abort",
      inputSchema: { type: "object" },
      timeoutMs: 5000,
      execute(_input, ctx): Promise<ToolResult> {
        seen = ctx.signal;
        return new Promise<ToolResult>((resolve) => {
          ctx.signal?.addEventListener("abort", () =>
            resolve({ ok: false, output: "", truncated: false, error: "aborted" }),
          );
        });
      },
    };
    const registry = new MapToolRegistry();
    registry.register(waiting);
    const executor = new DefaultToolExecutor(registry, 8000, undefined, undefined, 10_000);

    const pending = executor.run({ id: "1", name: "wait", arguments: {} }, { cwd, signal: parent.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    parent.abort();
    await expect(pending).resolves.toEqual({ ok: false, output: "", truncated: false, error: "aborted" });
    expect(seen?.aborted).toBe(true);
  });

  it("rejects an invalid executor timeout", async () => {
    const registry = new MapToolRegistry();
    expect(() => new DefaultToolExecutor(registry, 8000, undefined, undefined, -1)).toThrow(RangeError);
    expect(() => new DefaultToolExecutor(registry, 8000, undefined, undefined, 1.5)).toThrow(RangeError);
  });
});
