import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchFilesTool } from "../src/tools/builtin/search-files.js";

const tmpDirs: string[] = [];
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "auriga-search-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("search_files tool", () => {
  it("reports literal matches as path:line:text", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "const x = 1;\nconst needle = 2;\n");
    await writeFile(join(cwd, "b.ts"), "unrelated\n");
    const r = await searchFilesTool.execute({ pattern: "needle" }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("a.ts:2: const needle = 2;");
    expect(r.truncated).toBe(false);
  });

  it("searches recursively in name order", async () => {
    const cwd = await makeTmpDir();
    await mkdir(join(cwd, "src", "deep"), { recursive: true });
    await writeFile(join(cwd, "src", "deep", "z.ts"), "hit\n");
    await writeFile(join(cwd, "src", "a.ts"), "hit\n");
    const r = await searchFilesTool.execute({ pattern: "hit" }, { cwd });
    expect(r.output).toBe("src/a.ts:1: hit\nsrc/deep/z.ts:1: hit");
  });

  it("treats the pattern as a regex when asked", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "foo(1)\nbar\n");
    const r = await searchFilesTool.execute({ pattern: "^foo\\(\\d+\\)$", regex: true }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("a.ts:1: foo(1)");
  });

  it("matches case-insensitively only when asked", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "Needle\n");
    expect((await searchFilesTool.execute({ pattern: "needle" }, { cwd })).output).toBe("no matches for needle");
    const r = await searchFilesTool.execute({ pattern: "needle", ignore_case: true }, { cwd });
    expect(r.output).toBe("a.ts:1: Needle");
  });

  it("skips dependency and build directories", async () => {
    const cwd = await makeTmpDir();
    await mkdir(join(cwd, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(cwd, "node_modules", "pkg", "index.js"), "needle\n");
    await writeFile(join(cwd, "src.ts"), "needle\n");
    const r = await searchFilesTool.execute({ pattern: "needle" }, { cwd });
    expect(r.output).toBe("src.ts:1: needle");
  });

  it("skips binary files", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "blob.bin"), Buffer.from([0x6e, 0x65, 0x00, 0x65, 0x64, 0x6c, 0x65]));
    await writeFile(join(cwd, "text.txt"), "needle\n");
    const r = await searchFilesTool.execute({ pattern: "needle" }, { cwd });
    expect(r.output).toBe("text.txt:1: needle");
  });

  it("stops at max_results and says so", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "hit\nhit\nhit\n");
    const r = await searchFilesTool.execute({ pattern: "hit", max_results: 2 }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.truncated).toBe(true);
    expect(r.output).toContain("a.ts:1: hit");
    expect(r.output).toContain("a.ts:2: hit");
    expect(r.output).toContain("stopped at 2 matches");
    expect(r.output).not.toContain("a.ts:3");
  });

  it("searches a single file when path points at one", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "hit\n");
    await writeFile(join(cwd, "b.ts"), "hit\n");
    const r = await searchFilesTool.execute({ pattern: "hit", path: "b.ts" }, { cwd });
    expect(r.output).toBe("b.ts:1: hit");
  });

  it("rejects an invalid regex", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "x\n");
    const r = await searchFilesTool.execute({ pattern: "([", regex: true }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("invalid regex");
  });

  it("rejects a path outside cwd", async () => {
    const cwd = await makeTmpDir();
    const r = await searchFilesTool.execute({ pattern: "x", path: "../" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("outside cwd");
  });

  it("requires a non-empty pattern", async () => {
    const cwd = await makeTmpDir();
    const r = await searchFilesTool.execute({ pattern: "" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("non-empty");
  });
});
