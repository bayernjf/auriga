import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDirTool } from "../src/tools/builtin/read-dir.js";

const tmpDirs: string[] = [];
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "auriga-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("read_dir tool", () => {
  it("lists entries sorted alphabetically", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "c.txt"), "c");
    await writeFile(join(cwd, "a.txt"), "a");
    await mkdir(join(cwd, "sub"));
    const r = await readDirTool.execute({ path: "." }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("a.txt\nc.txt\nsub");
  });

  it("defaults to the current directory when path is omitted", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "x.txt"), "x");
    const r = await readDirTool.execute({}, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("x.txt");
  });

  it("lists a subdirectory", async () => {
    const cwd = await makeTmpDir();
    await mkdir(join(cwd, "sub"));
    await writeFile(join(cwd, "sub", "inner.txt"), "i");
    const r = await readDirTool.execute({ path: "sub" }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("inner.txt");
  });

  it("rejects paths outside cwd", async () => {
    const cwd = await makeTmpDir();
    const r = await readDirTool.execute({ path: "../secret" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("outside cwd");
  });

  it("is a read-only D0 tool", () => {
    expect(readDirTool.dangerLevel).toBe(0);
  });
});
