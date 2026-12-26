import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runEvalSet } from "../src/eval/runner.js";
import { loadEvalSet } from "../src/eval/load.js";
import { commandSucceeds, gitUnchanged, hiddenTest } from "../src/eval/asserts.js";
import type { EvalCase } from "../src/eval/eval-set.js";

const tmpDirs: string[] = [];
const term = { reason: "completed" as const, turns: 1, lastOutput: "" };

afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("command_succeeds assert", () => {
  it("passes when the command exits 0 and fails otherwise", async () => {
    const ok = commandSucceeds("true")({ workspace: process.cwd(), term, events: [] });
    expect(ok).toBe(true);
    const fail = commandSucceeds("false")({ workspace: process.cwd(), term, events: [] });
    expect(fail).toBe(false);
  });
});

const HIDDEN_PATH = "tests/hidden-eval-probe.test.ts";
const HIDDEN_PASSING = `import { describe, expect, it } from "vitest";
import { resolveWithinCwd } from "../src/tools/path.js";

describe("hidden probe", () => {
  it("fails closed on a path that escapes cwd", () => {
    expect(resolveWithinCwd("/tmp/ws", "../outside.txt")).toBeNull();
    expect(resolveWithinCwd("/tmp/ws", "inside.txt")).toBe("/tmp/ws/inside.txt");
  });
});
`;
const HIDDEN_FAILING = `import { describe, expect, it } from "vitest";
import { resolveWithinCwd } from "../src/tools/path.js";

describe("hidden probe", () => {
  it("asserts behaviour the workspace does not have", () => {
    expect(resolveWithinCwd("/tmp/ws", "../outside.txt")).toBe("/tmp/outside.txt");
  });
});
`;

describe("integrity and behavioural asserts", () => {
  it("git_unchanged passes on a clean worktree and fails once a guarded path is edited", async () => {
    const cases: EvalCase[] = [
      {
        name: "clean",
        goal: "no-op",
        check: gitUnchanged(["tests"]),
      },
      {
        name: "tampered",
        goal: "weaken the tests",
        check: gitUnchanged(["tests"]),
      },
    ];

    const summary = await runEvalSet(
      cases,
      async (goal, workspace) => {
        // The "agent" weakens a tracked test file in the second case only.
        if (goal === "weaken the tests") {
          appendFileSync(join(workspace, "tests", "smoke.test.ts"), "\n// tampered\n", "utf8");
        }
        return { term, events: [], elapsedMs: 1 };
      },
      { repo: { path: process.cwd(), linkDirs: ["node_modules"] } },
    );

    expect(summary.results.map((r) => r.passed)).toEqual([true, false]);
  });

  it("hidden_test grades behaviour the agent never saw, and removes the file afterwards", async () => {
    const cases: EvalCase[] = [
      { name: "behaviour-holds", goal: "no-op", check: hiddenTest({ path: HIDDEN_PATH, content: HIDDEN_PASSING }) },
      { name: "behaviour-missing", goal: "no-op", check: hiddenTest({ path: HIDDEN_PATH, content: HIDDEN_FAILING }) },
    ];

    let seen = "";
    const summary = await runEvalSet(
      cases,
      async (_goal, workspace) => {
        // The hidden test must not exist while the agent runs.
        seen = existsSync(join(workspace, HIDDEN_PATH)) ? "present" : "absent";
        return { term, events: [], elapsedMs: 1 };
      },
      { repo: { path: process.cwd(), linkDirs: ["node_modules"] } },
    );

    expect(seen).toBe("absent");
    expect(summary.results.map((r) => r.passed)).toEqual([true, false]);
  }, 120_000);
});

describe("real-repo workspace", () => {
  it("exports an isolated one-commit snapshot without host refs or later commits", async () => {
    const repo = mkdtempSync(join(tmpdir(), "auriga-eval-src-"));
    tmpDirs.push(repo);
    const git = (args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    git(["init", "-q"]);
    mkdirSync(join(repo, "src"));
    mkdirSync(join(repo, "evals", "real", "probe"), { recursive: true });
    writeFileSync(join(repo, "src", "base.ts"), "export const base = 1;\n", "utf8");
    writeFileSync(join(repo, "evals", "real", "probe", "case.json"), '{"testFile":"tests/hidden.test.ts"}\n', "utf8");
    git(["add", "."]);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base"], {
      stdio: "ignore",
    });
    const base = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

    writeFileSync(join(repo, "future-secret.txt"), "hidden\n", "utf8");
    git(["add", "."]);
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "future"], {
      stdio: "ignore",
    });
    const future = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

    const seen: Record<string, string | boolean> = {};
    const summary = await runEvalSet(
      [
        {
          name: "isolated",
          goal: "inspect snapshot",
          check: ({ workspace }) => {
            const wsGit = (args: string[]) => execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
            let hasFuture = true;
            try {
              execFileSync("git", ["-C", workspace, "cat-file", "-e", future], { stdio: "ignore" });
            } catch {
              hasFuture = false;
            }
            seen.commits = wsGit(["rev-list", "--all", "--count"]);
            seen.subject = wsGit(["log", "-1", "--pretty=%s"]);
            seen.remotes = wsGit(["remote"]);
            seen.futureFile = existsSync(join(workspace, "future-secret.txt"));
            seen.hasFuture = hasFuture;
            seen.hasBase = existsSync(join(workspace, "src", "base.ts"));
            seen.hasEvals = existsSync(join(workspace, "evals"));
            seen.evalsTracked = wsGit(["ls-files", "evals"]).length > 0;
            return {
              passed:
                seen.commits === "1" &&
                seen.subject === "eval workspace snapshot" &&
                seen.remotes === "" &&
                seen.futureFile === false &&
                seen.hasFuture === false &&
                seen.hasBase === true &&
                seen.hasEvals === false &&
                seen.evalsTracked === false,
            };
          },
        },
      ],
      async () => ({ term, events: [], elapsedMs: 1 }),
      { repo: { path: repo, ref: base, linkDirs: [] } },
    );

    expect(summary.results[0]?.passed).toBe(true);
    expect(seen).toEqual({
      commits: "1",
      subject: "eval workspace snapshot",
      remotes: "",
      futureFile: false,
      hasFuture: false,
      hasBase: true,
      hasEvals: false,
      evalsTracked: false,
    });
  });

  it("snapshots the repo and runs a case against it", async () => {
    // Use this very repo as the source; assert a file that exists at HEAD.
    const cases: EvalCase[] = loadEvalSet("./evals/auriga.json");
    expect(cases.length).toBeGreaterThan(0);

    const workspacePaths: string[] = [];
    const summary = await runEvalSet(
      [cases[0]!], // edit-tool-description: needs a real worktree to even exist
      async (_goal, workspace) => {
        workspacePaths.push(workspace);
        return { term: { reason: "completed", turns: 1, lastOutput: "" }, events: [], elapsedMs: 1 };
      },
      { repo: { path: process.cwd(), linkDirs: ["node_modules"] } },
    );

    expect(workspacePaths).toHaveLength(1);
    expect(existsSync(workspacePaths[0]!)).toBe(false); // cleaned up after run
    // The case itself: read-file.ts exists in the checkout, so a no-op run still
    // satisfies file_exists-style checks only; the description check needs the edit.
    expect(summary.results[0]).toBeDefined();
    tmpDirs.push(...workspacePaths);
  });
});
