import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventLog } from "../src/log/file-event-log.js";
import { SessionStore, sessionRoot } from "../src/host/session/store.js";
import { parseArgs } from "../src/cli/args.js";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

function sandbox(): { home: string; ws: string; root: string; cleanup: () => void } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "auriga-trace-")));
  const home = join(base, "home");
  const ws = join(base, "ws");
  mkdirSync(home, { recursive: true });
  mkdirSync(ws, { recursive: true });
  const root = sessionRoot(home);
  return {
    home,
    ws,
    root,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

/** A tiny failed session: goal → model ok → tool fails → model fails → error termination. */
function seedSession(root: string, cwd: string): { id: string; path: string } {
  const store = new SessionStore({ cwd, root });
  const { id, path, log } = store.create();
  log.append({ type: "goal", message: { role: "user", content: "fix the failing test" } });
  log.append({ type: "model_call", elapsedMs: 120, requestBytes: 400, ok: true });
  const call = { id: "c1", name: "run_shell", arguments: { command: "npm test" } };
  log.append({ type: "assistant", message: { role: "assistant", content: "Running tests.", toolCalls: [call] } });
  log.append({ type: "tool_intent", call, effectId: "e1" });
  log.append({ type: "tool_settled", call, effectId: "e1", result: { ok: false, output: "", truncated: false, error: "exit 1" } });
  log.append({ type: "model_call", elapsedMs: 90, requestBytes: 500, ok: false, error: "HTTP 500" });
  log.append({ type: "termination", term: { reason: "error", turns: 2, lastOutput: "boom" } });
  return { id, path };
}

describe("auriga trace CLI", () => {
  it("traces the newest session of the workspace and names the first problem", async () => {
    const box = sandbox();
    try {
      seedSession(box.root, box.ws);
      const res = await runCli(["trace", "last"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("goal: fix the failing test");
      expect(res.stdout).toContain("first problem: line 5");
      expect(res.stdout).toContain("[tool_settled] tool failed: run_shell: exit 1");
      expect(res.stdout).toMatch(/5\s+\S+\s+tool_settled\s+.*← first problem/);
      expect(res.stdout).toContain("termination: error after 2 turn(s)");
    } finally {
      box.cleanup();
    }
  });

  it("resolves a session id from any workspace and emits TraceReport JSON", async () => {
    const box = sandbox();
    try {
      const { id } = seedSession(box.root, box.ws);
      const res = await runCli(["trace", id, "--json"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(0);
      const report = JSON.parse(res.stdout) as {
        version: number;
        firstProblem?: { line: number; kind: string; detail: string };
        totals: { events: number; toolErrors: number; modelErrors: number };
      };
      expect(report.version).toBe(1);
      expect(report.firstProblem).toMatchObject({ line: 5, kind: "tool_settled" });
      expect(report.totals).toMatchObject({ events: 7, toolErrors: 1, modelErrors: 1 });
      // `last` from another cwd finds nothing.
      const other = join(box.ws, "..");
      const miss = await runCli(["trace", "last"], isolatedEnv(box.home), other);
      expect(miss.code).toBe(2);
      expect(miss.stderr).toContain("no sessions stored");
    } finally {
      box.cleanup();
    }
  });

  it("rejects a missing or multi-word target with usage", async () => {
    const box = sandbox();
    try {
      const res = await runCli(["trace"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("Usage: auriga trace");
      const missing = await runCli(["trace", "not-a-session"], isolatedEnv(box.home), box.ws);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("not a session id");
    } finally {
      box.cleanup();
    }
  });
});

describe("auriga sessions verify CLI", () => {
  it("verifies every stored session and exits 0 when the chains hold", async () => {
    const box = sandbox();
    try {
      seedSession(box.root, box.ws);
      const res = await runCli(["sessions", "verify"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("✓");
      expect(res.stdout).toContain("7 line(s) chained");
      expect(res.stdout).toContain("verified 1 file(s): 1 ok, 0 failed");
    } finally {
      box.cleanup();
    }
  });

  it("points at the line when an event was edited", async () => {
    const box = sandbox();
    try {
      const { id, path } = seedSession(box.root, box.ws);
      const original = readFileSync(path, "utf8");
      writeFileSync(path, original.replace("fix the failing test", "fix the FAILING test"));
      const res = await runCli(["sessions", "verify", id], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(1);
      expect(res.stdout).toContain("✗");
      expect(res.stdout).toContain("line 1: hash-mismatch");
      expect(res.stdout).toContain("1 failed");

      const json = await runCli(["sessions", "verify", id, "--json"], isolatedEnv(box.home), box.ws);
      expect(json.code).toBe(1);
      const parsed = JSON.parse(json.stdout) as { ok: boolean; files: { issues: { line: number; kind: string }[] }[] };
      expect(parsed.ok).toBe(false);
      expect(parsed.files[0]!.issues).toEqual([expect.objectContaining({ line: 1, kind: "hash-mismatch" })]);
    } finally {
      box.cleanup();
    }
  });

  it("points at the next line when an event was removed", async () => {
    const box = sandbox();
    try {
      const { path } = seedSession(box.root, box.ws);
      const lines = readFileSync(path, "utf8").trimEnd().split("\n");
      lines.splice(2, 1);
      writeFileSync(path, `${lines.join("\n")}\n`);
      const res = await runCli(["sessions", "verify", path], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(1);
      expect(res.stdout).toContain("line 3: prev-mismatch");
    } finally {
      box.cleanup();
    }
  });

  it("reports a truncated tail as a corrupt last line, and a legacy log as unchained", async () => {
    const box = sandbox();
    try {
      const { path } = seedSession(box.root, box.ws);
      const content = readFileSync(path, "utf8");
      writeFileSync(path, content.slice(0, content.length - 20));
      const cut = await runCli(["sessions", "verify", path], isolatedEnv(box.home), box.ws);
      expect(cut.code).toBe(1);
      expect(cut.stdout).toContain("line 7: corrupt");

      const legacy = join(box.ws, "legacy.jsonl");
      writeFileSync(
        legacy,
        `${JSON.stringify({ type: "goal", message: { role: "user", content: "old" }, at: 1 })}\n`,
      );
      const res = await runCli(["sessions", "verify", legacy], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("no hash chain");
    } finally {
      box.cleanup();
    }
  });

  it("says there is nothing to verify in an empty home and rejects a bad action", async () => {
    const box = sandbox();
    try {
      const empty = await runCli(["sessions", "verify"], isolatedEnv(box.home), box.ws);
      expect(empty.code).toBe(0);
      expect(empty.stdout).toContain("no sessions to verify");
      const bad = await runCli(["sessions", "check"], isolatedEnv(box.home), box.ws);
      expect(bad.code).toBe(2);
      expect(bad.stderr).toContain("Usage: auriga sessions verify");
    } finally {
      box.cleanup();
    }
  });

  it("keeps the chain intact when a session is continued through the store", async () => {
    const box = sandbox();
    try {
      const { path } = seedSession(box.root, box.ws);
      const reopened = FileEventLog.load(path);
      reopened.append({ type: "assistant", message: { role: "assistant", content: "more" } });
      const res = await runCli(["sessions", "verify", path], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain("8 line(s) chained");
    } finally {
      box.cleanup();
    }
  });
});

describe("session logs written by a real run", () => {
  it("chains a live --mock run's session and traces it without a problem", async () => {
    const box = sandbox();
    try {
      const run = await runCli(["-p", "--mock", "--danger-level", "3", "-C", box.ws, "say hi"], isolatedEnv(box.home), box.ws);
      expect(run.code).toBe(0);
      const verify = await runCli(["sessions", "verify"], isolatedEnv(box.home), box.ws);
      expect(verify.code).toBe(0);
      expect(verify.stdout).toMatch(/\d+ line\(s\) chained/);
      const trace = await runCli(["trace", "last", "--json"], isolatedEnv(box.home), box.ws);
      expect(trace.code).toBe(0);
      const report = JSON.parse(trace.stdout) as { firstProblem?: unknown; termination?: { reason: string }; totals: { chainedEvents?: number } };
      expect(report.firstProblem).toBeUndefined();
      expect(report.termination?.reason).toBe("completed");
    } finally {
      box.cleanup();
    }
  }, 60_000);
});

describe("arg parsing for the new subcommands", () => {
  it("recognises trace/sessions/history/regression as subcommands and keeps the target as goal", () => {
    expect(parseArgs(["trace", "last"])).toMatchObject({ command: "trace", goal: "last" });
    expect(parseArgs(["sessions", "verify", "abc"])).toMatchObject({ command: "sessions", goal: "verify abc" });
    expect(parseArgs(["history", "--json", "h.jsonl"])).toMatchObject({ command: "history", goal: "h.jsonl", json: true });
    expect(parseArgs(["regression", "evals/regression.json"])).toMatchObject({ command: "regression", goal: "evals/regression.json" });
  });

  it("parses --eval-history as a value flag", () => {
    expect(parseArgs(["--eval", "evals/x.json", "--eval-history", ".auriga/h.jsonl"])).toMatchObject({
      eval: "evals/x.json",
      evalHistory: ".auriga/h.jsonl",
    });
    expect(parseArgs(["history", "auriga"])).toMatchObject({ command: "history", goal: "auriga" });
  });
});