import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedPaths,
  changesAllowed,
  loadRealEvalSet,
  parseRealCase,
  pathAllowed,
} from "../src/eval/real.js";

const dirs: string[] = [];
function makeDir(prefix = "auriga-real-eval-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("real eval set loader", () => {
  it("loads all six cases with per-case refs and timeouts", () => {
    const cases = loadRealEvalSet("evals/real", process.cwd());
    expect(cases.map((c) => c.name)).toEqual([
      "credential-paths",
      "package-model-kit",
      "usage-drain",
      "usage-gaps",
      "usage-swallow",
      "zip-bomb-bound",
    ]);
    for (const c of cases) {
      expect(c.repoRef).toMatch(/\^$/);
      expect(c.timeoutMs).toBe(180_000);
      expect(c.goal.length).toBeGreaterThan(20);
    }
  });

  it("rejects malformed case specs", () => {
    const base = { name: "x", goal: "do it", baseCommit: "HEAD", testFile: "tests/a.test.ts", timeoutSec: 10, allowPaths: ["src/a.ts"] };
    expect(parseRealCase(base, "case").name).toBe("x");
    expect(() => parseRealCase({ ...base, name: "" }, "case")).toThrow(/name/);
    expect(() => parseRealCase({ ...base, testFile: "../etc/passwd" }, "case")).toThrow(/testFile/);
    expect(() => parseRealCase({ ...base, timeoutSec: 0 }, "case")).toThrow(/timeoutSec/);
    expect(() => parseRealCase({ ...base, allowPaths: [] }, "case")).toThrow(/allowPaths/);
    expect(() => parseRealCase({ ...base, allowPaths: ["/abs"] }, "case")).toThrow(/allowPaths\[0\]/);
  });

  it("rejects an unknown baseCommit or a missing testFile", () => {
    const dir = makeDir();
    const spec = {
      name: "x",
      goal: "do it",
      baseCommit: "0000000000000000000000000000000000000000",
      testFile: "tests/zip-guards.test.ts",
      timeoutSec: 10,
      allowPaths: ["src/a.ts"],
    };
    const caseDir = join(dir, "x");
    mkdirSync(caseDir);
    writeFileSync(join(caseDir, "case.json"), JSON.stringify(spec), "utf8");
    expect(() => loadRealEvalSet(dir, process.cwd())).toThrow(/baseCommit/);

    writeFileSync(join(caseDir, "case.json"), JSON.stringify({ ...spec, baseCommit: "HEAD", testFile: "tests/no-such.test.ts" }), "utf8");
    expect(() => loadRealEvalSet(dir, process.cwd())).toThrow(/testFile/);
  });
});

describe("allowPaths grading", () => {
  it("allows exact files and paths under an allowed directory", () => {
    expect(pathAllowed("src/tools/zip.ts", ["src/tools/zip.ts"])).toBe(true);
    expect(pathAllowed("src/tools/sub/a.ts", ["src/tools"])).toBe(true);
    expect(pathAllowed("src/toolsx/a.ts", ["src/tools"])).toBe(false);
    expect(pathAllowed("tests/zip-guards.test.ts", ["src/tools/zip.ts"])).toBe(false);
  });

  it("reads changed paths from a real worktree and enforces the allow list", () => {
    const repo = makeDir();
    const git = (args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    git(["init", "-q"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "test"]);
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(repo, "src", "b.ts"), "export const b = 1;\n", "utf8");
    git(["add", "."]);
    git(["commit", "-q", "-m", "init"]);

    expect(changedPaths(repo)).toEqual([]);
    expect(changesAllowed(repo, ["src/a.ts"])).toBe(true);

    // Harness-provided dependency links are symlinks, which `node_modules/` in
    // .gitignore does not cover; they must not count as agent edits.
    symlinkSync(join(repo, "src"), join(repo, "node_modules"), "dir");
    expect(changedPaths(repo)).toEqual([]);

    writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n", "utf8");
    expect(changedPaths(repo)).toEqual(["src/a.ts"]);
    expect(changesAllowed(repo, ["src/a.ts"])).toBe(true);

    writeFileSync(join(repo, "src", "b.ts"), "export const b = 2;\n", "utf8");
    expect(changesAllowed(repo, ["src/a.ts"])).toBe(false);
    expect(changesAllowed(repo, ["src/a.ts", "src/b.ts"])).toBe(true);
  });
});