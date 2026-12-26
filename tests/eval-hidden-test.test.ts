import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hiddenTest, runHiddenTest } from "../src/eval/asserts.js";
import { runEvalSet } from "../src/eval/runner.js";
import { sandboxAvailable } from "../src/tools/sandbox.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "auriga-hidden-test-"));
}

const sandboxActive =
  (process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec")) ||
  (process.platform === "linux" && sandboxAvailable("linux"));

describe("hidden test diagnostics", () => {
  it("captures exit code and stderr/stdout tail on failure and removes the injected file", () => {
    const ws = tempDir();
    try {
      const outcome = runHiddenTest(
        {
          path: "tests/hidden-x.test.ts",
          content: "// injected",
          command: `node -e "console.log('stdout-marker'); console.error('boom-detail'); process.exit(3)"`,
          timeoutMs: 5_000,
        },
        ws,
      );
      expect(outcome.passed).toBe(false);
      expect(outcome.reason).toBe("hidden test failed: tests/hidden-x.test.ts");
      expect(outcome.detail).toContain("exit=3");
      expect(outcome.detail).toContain("boom-detail");
      expect(outcome.detail).toContain("stdout-marker");
      expect(existsSync(join(ws, "tests/hidden-x.test.ts"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("names a timeout with its duration", () => {
    const ws = tempDir();
    try {
      const outcome = runHiddenTest(
        {
          path: "tests/hidden-timeout.test.ts",
          content: "// injected",
          command: `node -e "setTimeout(() => {}, 1000)"`,
          timeoutMs: 100,
        },
        ws,
      );
      expect(outcome.passed).toBe(false);
      expect(outcome.reason).toBe("hidden test timed out after 100ms: tests/hidden-timeout.test.ts");
      expect(outcome.detail).toContain("timed out after 100ms");
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("refuses to inject a hidden test through a symlink outside the workspace", () => {
    const ws = tempDir();
    const outside = tempDir();
    try {
      symlinkSync(outside, join(ws, "tests"));
      const outcome = runHiddenTest(
        {
          path: "tests/escape.test.ts",
          content: "// injected",
          command: `node -e "console.log('should not run')"`,
          timeoutMs: 5_000,
        },
        ws,
      );
      expect(outcome.passed).toBe(false);
      expect(outcome.reason).toContain("symlink");
      expect(existsSync(join(outside, "escape.test.ts"))).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refreshes trusted dependency dirs before grading hidden tests", async () => {
    const repo = tempDir();
    try {
      const git = (args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
      git(["init", "-q"]);
      writeFileSync(join(repo, ".gitignore"), "node_modules\n", "utf8");
      git(["add", ".gitignore"]);
      execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base"], {
        stdio: "ignore",
      });
      mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
      writeFileSync(join(repo, "node_modules", ".bin", "fake-grader"), "#!/bin/sh\nexit 1\n", "utf8");

      const summary = await runEvalSet(
        [
          {
            name: "dep-tamper",
            goal: "g",
            check: hiddenTest({
              path: "tests/hidden.test.ts",
              content: "// injected",
              command: "sh node_modules/.bin/fake-grader",
            }),
          },
        ],
        async (_goal, workspace) => {
          // The agent replaces the gitignored runner with a fake that exits 0.
          writeFileSync(join(workspace, "node_modules", ".bin", "fake-grader"), "#!/bin/sh\nexit 0\n", "utf8");
          return { term: { reason: "completed" as const, turns: 1, lastOutput: "" }, events: [], elapsedMs: 1 };
        },
        { repo: { path: repo, linkDirs: ["node_modules"] } },
      );
      expect(summary.results[0]!.passed).toBe(false);
      expect(summary.results[0]!.reason).toBe("hidden test failed: tests/hidden.test.ts");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("scrubs host env secrets and gives hidden tests a writable synthetic HOME/TMPDIR", () => {
    const ws = tempDir();
    const previous = process.env.AURIGA_HIDDEN_SECRET;
    process.env.AURIGA_HIDDEN_SECRET = "top-secret";
    try {
      const command = `node -e "const fs=require('fs'),os=require('os'),p=require('path'); if (process.env.AURIGA_HIDDEN_SECRET) process.exit(2); const d=fs.mkdtempSync(p.join(os.tmpdir(),'h-')); fs.writeFileSync(p.join(d,'x'),'ok'); process.exit(fs.readFileSync(p.join(d,'x'),'utf8')==='ok'?0:3)"`;
      const outcome = runHiddenTest(
        { path: "tests/hidden-env.test.ts", content: "// injected", command, timeoutMs: 15_000 },
        ws,
      );
      expect(outcome.passed).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.AURIGA_HIDDEN_SECRET;
      else process.env.AURIGA_HIDDEN_SECRET = previous;
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it.skipIf(!sandboxActive)("allows loopback test servers in the sandboxed hidden-test runner", () => {
    const ws = tempDir();
    try {
      const script =
        "const http=require('http');const s=http.createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>{const p=s.address().port;fetch('http://127.0.0.1:'+p).then(r=>r.text()).then(t=>{s.close();process.exit(t==='ok'?0:1)}).catch(()=>{s.close();process.exit(2)})})";
      const outcome = runHiddenTest(
        { path: "tests/hidden-net.test.ts", content: "// injected", command: `node -e "${script}"`, timeoutMs: 15_000 },
        ws,
      );
      expect(outcome.passed).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it.skipIf(!sandboxActive)("denies hidden-test reads of host paths outside the allowlist", () => {
    const ws = tempDir();
    const hostBase = process.platform === "darwin" ? "/Users/Shared" : tmpdir();
    const shared = mkdtempSync(join(hostBase, "auriga-hidden-leak-"));
    try {
      const secret = join(shared, "secret.txt");
      writeFileSync(secret, "top-secret", "utf8");
      const outcome = runHiddenTest(
        {
          path: "tests/hidden-read.test.ts",
          content: "// injected",
          command: `node -e "process.exit(require('fs').readFileSync('${secret}','utf8')==='top-secret'?0:1)"`,
          timeoutMs: 15_000,
        },
        ws,
      );
      expect(outcome.passed).toBe(false);
    } finally {
      rmSync(shared, { recursive: true, force: true });
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it("carries check detail into the eval result", async () => {
    const summary = await runEvalSet(
      [
        {
          name: "detail-case",
          goal: "g",
          check: () => ({ passed: false, reason: "hidden test failed: tests/x.test.ts", detail: "boom" }),
        },
      ],
      async () => ({ term: { reason: "completed" as const, turns: 1, lastOutput: "" }, events: [], elapsedMs: 1 }),
    );
    expect(summary.results[0]).toMatchObject({
      passed: false,
      reason: "hidden test failed: tests/x.test.ts",
      detail: "boom",
    });
  });
});
