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
});
