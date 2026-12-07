import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countOccurrences, editFileTool } from "../src/tools/builtin/edit-file.js";

const tmpDirs: string[] = [];
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "auriga-edit-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("countOccurrences", () => {
  it("counts non-overlapping occurrences", () => {
    expect(countOccurrences("aaaa", "aa")).toBe(2);
    expect(countOccurrences("abc", "z")).toBe(0);
  });
});

describe("edit_file tool", () => {
  it("replaces a unique string and leaves the rest untouched", async () => {
    const cwd = await makeTmpDir();
    const file = join(cwd, "a.ts");
    await writeFile(file, "const a = 1;\nconst b = 2;\n");
    const r = await editFileTool.execute({ path: "a.ts", old_string: "const b = 2;", new_string: "const b = 3;" }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toBe("edited a.ts: 1 occurrence(s) replaced (2 → 2 lines)");
    expect(await readFile(file, "utf8")).toBe("const a = 1;\nconst b = 3;\n");
  });

  it("fails when the string is absent", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "x\n");
    const r = await editFileTool.execute({ path: "a.ts", old_string: "nope", new_string: "y" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("not found");
  });

  it("refuses an ambiguous string instead of guessing", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "return null;\nreturn null;\n");
    const r = await editFileTool.execute({ path: "a.ts", old_string: "return null;", new_string: "return 0;" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("appears 2 times");
    expect(r.error).toContain("replace_all");
  });

  it("replaces every occurrence when replace_all is true", async () => {
    const cwd = await makeTmpDir();
    const file = join(cwd, "a.ts");
    await writeFile(file, "old\nmid\nold\n");
    const r = await editFileTool.execute({ path: "a.ts", old_string: "old", new_string: "new", replace_all: true }, { cwd });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("2 occurrence(s)");
    expect(await readFile(file, "utf8")).toBe("new\nmid\nnew\n");
  });

  it("keeps dollar signs in the replacement literal", async () => {
    const cwd = await makeTmpDir();
    const file = join(cwd, "a.ts");
    await writeFile(file, "const x = placeholder;\n");
    const r = await editFileTool.execute({ path: "a.ts", old_string: "placeholder", new_string: "'$&'" }, { cwd });
    expect(r.ok).toBe(true);
    expect(await readFile(file, "utf8")).toBe("const x = '$&';\n");
  });

  it("rejects an empty old_string", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "a.ts"), "x\n");
    const r = await editFileTool.execute({ path: "a.ts", old_string: "", new_string: "y" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("must not be empty");
  });

  it("rejects a path outside cwd", async () => {
    const cwd = await makeTmpDir();
    const r = await editFileTool.execute({ path: "../a.ts", old_string: "a", new_string: "b" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("outside cwd");
  });

  it("reports a missing file as an error rather than creating it", async () => {
    const cwd = await makeTmpDir();
    const r = await editFileTool.execute({ path: "missing.ts", old_string: "a", new_string: "b" }, { cwd });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("ENOENT");
  });
});
