import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { atToken, completeAt, type Entry } from "../src/ui/complete.js";

const tree: Record<string, Entry[]> = {
  "/work": [
    { name: "src", isDir: true },
    { name: "README.md", isDir: false },
    { name: "src-old", isDir: false },
    { name: ".env", isDir: false },
  ],
  "/work/src": [
    { name: "cli.ts", isDir: false },
    { name: "ui", isDir: true },
  ],
};

const listDir = (dir: string): Entry[] => {
  const entries = tree[dir];
  if (!entries) throw new Error(`ENOENT ${dir}`);
  return entries;
};

describe("atToken", () => {
  it("finds the token at the cursor", () => {
    expect(atToken("@src")).toBe("@src");
    expect(atToken("read @src/cli")).toBe("@src/cli");
    expect(atToken("  @")).toBe("@");
  });

  it("ignores an @ that is part of a word or already finished", () => {
    expect(atToken("mail me at foo@bar")).toBeNull();
    expect(atToken("@src ")).toBeNull();
    expect(atToken("no token")).toBeNull();
  });
});

describe("completeAt", () => {
  it("lists one level of the workspace and puts directories first", () => {
    const result = completeAt("@", "/work", { listDir });
    expect(result?.replace).toBe("@");
    expect(result?.hits).toEqual(["@src/", "@README.md", "@src-old"]);
  });

  it("filters by what was typed", () => {
    const result = completeAt("look at @sr", "/work", { listDir });
    expect(result?.hits).toEqual(["@src/", "@src-old"]);
  });

  it("walks into a directory and keeps the prefix", () => {
    const result = completeAt("@src/", "/work", { listDir });
    expect(result?.hits).toEqual(["@src/ui/", "@src/cli.ts"]);
    expect(result?.replace).toBe("@src/");
  });

  it("shows dotfiles only when asked for", () => {
    expect(completeAt("@", "/work", { listDir })?.hits).not.toContain("@.env");
    expect(completeAt("@.e", "/work", { listDir })?.hits).toEqual(["@.env"]);
  });

  it("returns no hits for a directory that does not exist", () => {
    expect(completeAt("@nope/x", "/work", { listDir })).toEqual({ hits: [], replace: "@nope/x" });
  });

  it("caps how many options it offers", () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ name: `f${i}.ts`, isDir: false }));
    const result = completeAt("@f", "/big", { listDir: () => many, limit: 5 });
    expect(result?.hits).toHaveLength(5);
  });

  it("returns null when the line has no @ token", () => {
    expect(completeAt("just typing", "/work", { listDir })).toBeNull();
  });
});

describe("completeAt on disk", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "auriga-complete-"));
    mkdirSync(join(dir, "pkg"));
    writeFileSync(join(dir, "package.json"), "{}");
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the real workspace", () => {
    const result = completeAt("@p", dir);
    expect(result?.hits).toEqual(["@pkg/", "@package.json"]);
  });
});
