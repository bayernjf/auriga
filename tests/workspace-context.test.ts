import { describe, expect, it, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS_MD_LIMIT, collectAgentsMd, discoverSkillDirs, gitRoot } from "../src/context/workspace.js";

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-workspace-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

/** A repository with a nested working directory. */
function repo(): { root: string; nested: string; home: string } {
  const root = makeDir();
  mkdirSync(join(root, ".git"));
  const nested = join(root, "packages", "app");
  mkdirSync(nested, { recursive: true });
  return { root, nested, home: makeDir() };
}

describe("gitRoot", () => {
  it("finds the nearest ancestor that holds .git", () => {
    const { root, nested } = repo();
    expect(gitRoot(nested)).toBe(root);
  });

  it("is undefined outside a repository", () => {
    expect(gitRoot(makeDir())).toBeUndefined();
  });
});

describe("collectAgentsMd", () => {
  it("concatenates from the git root down to cwd, the user's file first", async () => {
    const { root, nested, home } = repo();
    write(join(home, ".auriga", "AGENTS.md"), "user level");
    write(join(root, "AGENTS.md"), "root level");
    write(join(root, "packages", "AGENTS.md"), "package level");
    write(join(nested, "AGENTS.md"), "app level");

    const result = await collectAgentsMd(nested, home);
    expect(result.text).toBe("user level\n\nroot level\n\npackage level\n\napp level");
    expect(result.omitted).toEqual([]);
    expect(result.sources).toEqual([
      join(home, ".auriga", "AGENTS.md"),
      join(root, "AGENTS.md"),
      join(root, "packages", "AGENTS.md"),
      join(nested, "AGENTS.md"),
    ]);
  });

  it("takes only cwd when the directory is not a repository", async () => {
    const dir = makeDir();
    const parent = join(dir, "..");
    write(join(dir, "AGENTS.md"), "here");
    write(join(parent, `AGENTS-${dir.split("/").pop()}.md`), "not collected");

    const result = await collectAgentsMd(dir, makeDir());
    expect(result.text).toBe("here");
    expect(result.sources).toEqual([join(dir, "AGENTS.md")]);
  });

  it("is empty when there is nothing to read", async () => {
    const { nested, home } = repo();
    const result = await collectAgentsMd(nested, home);
    expect(result.text).toBe("");
    expect(result.sources).toEqual([]);
  });

  it("drops the earliest files over the limit and says which", async () => {
    const { root, nested, home } = repo();
    const big = "x".repeat(20 * 1024);
    write(join(home, ".auriga", "AGENTS.md"), `user ${big}`);
    write(join(root, "AGENTS.md"), `root ${big}`);
    write(join(root, "packages", "AGENTS.md"), `package ${big}`);
    write(join(nested, "AGENTS.md"), "nearest");

    const result = await collectAgentsMd(nested, home);
    expect(result.omitted).toEqual([join(home, ".auriga", "AGENTS.md"), join(root, "AGENTS.md")]);
    expect(result.text).toContain("omitted 2 earlier AGENTS.md file(s)");
    expect(result.text).toContain("nearest");
    expect(result.text).not.toContain("user xxxx");
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(AGENTS_MD_LIMIT + 512);
  });

  it("cuts the head of a single file that is over the limit", async () => {
    const { nested, home } = repo();
    write(join(nested, "AGENTS.md"), `HEAD${"y".repeat(AGENTS_MD_LIMIT)}-TAIL`);

    const result = await collectAgentsMd(nested, home);
    expect(result.truncated).toBe(true);
    expect(result.text).toContain("the beginning of AGENTS.md was cut");
    expect(result.text).toContain("-TAIL");
    expect(result.text).not.toContain("HEAD");
  });
});

describe("discoverSkillDirs", () => {
  it("finds project and user skills, skipping directories without SKILL.md", async () => {
    const { root, nested, home } = repo();
    write(join(root, ".agents", "skills", "beta", "SKILL.md"), "---\nname: beta\ndescription: b\n---\n");
    write(join(root, ".agents", "skills", "alpha", "SKILL.md"), "---\nname: alpha\ndescription: a\n---\n");
    write(join(root, ".agents", "skills", "notes", "README.md"), "not a skill");
    write(join(home, ".agents", "skills", "mine", "SKILL.md"), "---\nname: mine\ndescription: m\n---\n");

    const result = await discoverSkillDirs(nested, home);
    expect(result.project).toEqual([
      join(root, ".agents", "skills", "alpha"),
      join(root, ".agents", "skills", "beta"),
    ]);
    expect(result.user).toEqual([join(home, ".agents", "skills", "mine")]);
  });

  it("follows a symlinked skill directory", async () => {
    const { root, nested, home } = repo();
    const target = makeDir();
    write(join(target, "SKILL.md"), "---\nname: linked\ndescription: l\n---\n");
    mkdirSync(join(root, ".agents", "skills"), { recursive: true });
    symlinkSync(target, join(root, ".agents", "skills", "linked"));

    const result = await discoverSkillDirs(nested, home);
    expect(result.project).toEqual([join(root, ".agents", "skills", "linked")]);
  });

  it("has no project skills outside a repository", async () => {
    const dir = makeDir();
    const result = await discoverSkillDirs(dir, makeDir());
    expect(result.project).toEqual([]);
    expect(result.user).toEqual([]);
  });
});
