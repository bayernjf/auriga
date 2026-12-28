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
  realCaseGoal,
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
      expect(c.goal).toMatch(/only modify|Only modify/);
      expect(c.goal).toMatch(/test/i);
    }
    const drain = cases.find((c) => c.name === "usage-drain");
    expect(drain?.goal).toContain("Scope: only modify these paths: src/cli.ts, src/model/kit.ts.");
    expect(drain?.goal).toContain("Do not modify tests or any other files.");
    expect(drain?.maxTurns).toBeUndefined();
    const gaps = cases.find((c) => c.name === "usage-gaps");
    expect(gaps?.maxTurns).toBe(120);
    expect(gaps?.goal).toContain("cached=true");
    expect(gaps?.goal).toContain("provider response omits usage, skip the usage report");
    const credential = cases.find((c) => c.name === "credential-paths");
    expect(credential?.goal).toContain("at or under credential directories");
    expect(credential?.goal).toContain(".git/config");
    expect(credential?.goal).toContain("including `dotenv` for `.env` files");
  });

  it("appends allowPaths scope only when the case goal does not already state it", () => {
    expect(realCaseGoal({ goal: "Fix the bug.", allowPaths: ["src/a.ts", "src/b.ts"] })).toBe(
      "Fix the bug.\n\nScope: only modify these paths: src/a.ts, src/b.ts. Do not modify tests or any other files.",
    );
    const scoped = "Fix it. Only modify src/a.ts; do not modify any test files or other files.";
    expect(realCaseGoal({ goal: scoped, allowPaths: ["src/a.ts"] })).toBe(scoped);
    // Incomplete existing mentions still get the exact allowPaths reminder.
    expect(realCaseGoal({ goal: "Only modify src/a.ts.", allowPaths: ["src/a.ts"] })).toContain(
      "Scope: only modify these paths: src/a.ts.",
    );
  });

  it("rejects malformed case specs", () => {
    const base = { name: "x", goal: "do it", baseCommit: "HEAD", goldenCommit: "HEAD", testFile: "tests/a.test.ts", timeoutSec: 10, allowPaths: ["src/a.ts"] };
    expect(parseRealCase(base, "case").name).toBe("x");
    expect(parseRealCase({ ...base, maxTurns: 80 }, "case").maxTurns).toBe(80);
    for (const bad of [0, -1, 1.5, "80"]) {
      expect(() => parseRealCase({ ...base, maxTurns: bad }, "case")).toThrow(/maxTurns/);
    }
    expect(() => parseRealCase({ ...base, name: "" }, "case")).toThrow(/name/);
    expect(() => parseRealCase({ ...base, goldenCommit: "" }, "case")).toThrow(/goldenCommit/);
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
      goldenCommit: "HEAD",
      testFile: "tests/zip-guards.test.ts",
      timeoutSec: 10,
      allowPaths: ["src/a.ts"],
    };
    const caseDir = join(dir, "x");
    mkdirSync(caseDir);
    writeFileSync(join(caseDir, "case.json"), JSON.stringify(spec), "utf8");
    expect(() => loadRealEvalSet(dir, process.cwd())).toThrow(/baseCommit/);

    writeFileSync(join(caseDir, "case.json"), JSON.stringify({ ...spec, goldenCommit: "0000000000000000000000000000000000000000", baseCommit: "HEAD" }), "utf8");
    expect(() => loadRealEvalSet(dir, process.cwd())).toThrow(/goldenCommit/);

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

describe("real case failure classification", () => {
  /** A repo with a committed src/a.ts and tests/x.test.ts, plus a clean clone to grade. */
  function makeRepo(): { repo: string; setDir: string; clone: () => string } {
    const repo = makeDir();
    const git = (args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    git(["init", "-q"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "test"]);
    mkdirSync(join(repo, "src"));
    mkdirSync(join(repo, "tests"));
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(repo, "tests", "x.test.ts"), "export const t = 1;\n", "utf8");
    git(["add", "."]);
    git(["commit", "-q", "-m", "init"]);

    const setDir = makeDir("auriga-real-set-");
    const caseDir = join(setDir, "x");
    mkdirSync(caseDir);
    writeFileSync(
      join(caseDir, "case.json"),
      JSON.stringify({
        name: "x",
        goal: "fix the bug",
        baseCommit: "HEAD",
        goldenCommit: "HEAD",
        testFile: "tests/x.test.ts",
        timeoutSec: 10,
        allowPaths: ["src/a.ts"],
      }),
      "utf8",
    );
    const clone = (): string => {
      const ws = makeDir("auriga-real-ws-");
      execFileSync("git", ["clone", "-q", repo, ws], { stdio: "ignore" });
      return ws;
    };
    return { repo, setDir, clone };
  }

  const ctx = (workspace: string) => ({
    term: { reason: "completed" as const, turns: 1, lastOutput: "" },
    events: [],
    workspace,
  });

  it("names a change outside allowPaths", async () => {
    const { repo, setDir, clone } = makeRepo();
    const [c] = loadRealEvalSet(setDir, repo);
    const ws = clone();
    writeFileSync(join(ws, "src", "b.ts"), "export const b = 1;\n", "utf8");
    expect(await c!.check(ctx(ws))).toEqual({
      passed: false,
      reason: "changed paths outside allowPaths: src/b.ts",
    });
  });

  it("tells an untouched workspace apart from a wrong fix", async () => {
    const { repo, setDir, clone } = makeRepo();
    const [c] = loadRealEvalSet(setDir, repo);

    // Nothing changed: the hidden test cannot pass, and the report must say the
    // agent never touched the repo rather than blaming its fix.
    const untouched = await c!.check(ctx(clone()));
    expect(untouched).toMatchObject({ passed: false });
    expect((untouched as { reason: string }).reason).toContain("no changes in the workspace");

    // An allowed change whose hidden test still fails: this clone has no vitest
    // binary, so the grader's own test run cannot succeed.
    const ws = clone();
    writeFileSync(join(ws, "src", "a.ts"), "export const a = 2;\n", "utf8");
    const failed = await c!.check(ctx(ws));
    expect(failed).toMatchObject({ passed: false, reason: "hidden test failed: tests/x.test.ts" });
    expect((failed as { detail?: string }).detail).toBeTruthy();
  });
});