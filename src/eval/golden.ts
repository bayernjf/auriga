import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHiddenTest, type HiddenTestOutcome } from "./asserts.js";
import { changedPaths, pathAllowed, realHiddenTestSpec, type RealCaseSpec } from "./real.js";
import { materializeWorkspaceDirs } from "./workspace.js";

const PATCH_MAX_BUFFER = 16 * 1024 * 1024;

function errorText(err: unknown): string {
  const e = err as { stderr?: string | Buffer; stdout?: string | Buffer; message?: string };
  const stderr = typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? "");
  const stdout = typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? "");
  const output = [stdout, stderr].filter((part) => part.trim() !== "").join("\n").trim();
  return output || e.message || String(err);
}

/**
 * Golden PASS gate for one real case:
 * checkout `baseCommit`, apply only the golden commit's diffs under
 * `allowPaths` (the hidden test lives in HEAD and is injected at grading time,
 * never applied from the golden commit), enforce the same changed-path check
 * as the grader, then run the hidden test. A failing result means the ruler
 * itself needs attention before an agent failure in this case is meaningful.
 */
export function runRealGoldenCheck(spec: RealCaseSpec, repoPath: string): HiddenTestOutcome {
  const parent = mkdtempSync(join(tmpdir(), `auriga-golden-${spec.name.replace(/[^a-z0-9-]/gi, "-")}-`));
  const workspace = join(parent, "wt");
  try {
    execFileSync("git", ["-C", repoPath, "worktree", "add", "--detach", workspace, spec.baseCommit], {
      stdio: "ignore",
      timeout: 60_000,
    });
    materializeWorkspaceDirs(repoPath, workspace, ["node_modules"]);

    const goldenChanged = execFileSync(
      "git",
      ["-C", repoPath, "diff", "--name-only", spec.baseCommit, spec.goldenCommit],
      { encoding: "utf8", timeout: 30_000 },
    )
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const allowedGolden = goldenChanged.filter((path) => pathAllowed(path, spec.allowPaths));
    if (allowedGolden.length === 0) {
      return {
        passed: false,
        reason: `golden check failed: ${spec.name}: golden commit changes no allowed paths`,
        detail: `changed: ${goldenChanged.join(", ") || "(none)"}; allowPaths: ${spec.allowPaths.join(", ")}`,
      };
    }

    const patch = execFileSync(
      "git",
      ["-C", repoPath, "diff", "--binary", spec.baseCommit, spec.goldenCommit, "--", ...allowedGolden],
      { encoding: "utf8", timeout: 30_000, maxBuffer: PATCH_MAX_BUFFER },
    );
    try {
      execFileSync("git", ["-C", workspace, "apply", "-"], {
        input: patch,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: PATCH_MAX_BUFFER,
      });
    } catch (err) {
      return { passed: false, reason: `golden check failed: ${spec.name}: git apply failed`, detail: errorText(err) };
    }

    const applied = changedPaths(workspace);
    const disallowed = applied.filter((path) => !pathAllowed(path, spec.allowPaths));
    if (disallowed.length > 0) {
      return {
        passed: false,
        reason: `golden check failed: ${spec.name}: changed paths outside allowPaths: ${disallowed.join(", ")}`,
      };
    }

    const outcome = runHiddenTest(realHiddenTestSpec(spec, repoPath), workspace);
    if (outcome.passed) return { passed: true };
    return {
      passed: false,
      reason: `golden check failed: ${spec.name}: ${outcome.reason ?? `hidden test failed: ${spec.testFile}`}`,
      ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
    };
  } catch (err) {
    return { passed: false, reason: `golden check failed: ${spec.name}: ${err instanceof Error ? err.message : String(err)}`, detail: errorText(err) };
  } finally {
    try {
      execFileSync("git", ["-C", repoPath, "worktree", "remove", "--force", workspace], { stdio: "ignore", timeout: 60_000 });
    } catch {
      // best effort; rm below still cleans the temporary directory
    }
    rmSync(parent, { recursive: true, force: true });
  }
}
