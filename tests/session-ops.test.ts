import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventLog } from "../src/log/file-event-log.js";
import { verifyLogChain } from "../src/log/hash-chain.js";
import { SessionStore, sessionRoot, isSessionId } from "../src/host/session/store.js";
import { ForkIntegrityError, ForkRequestError, forkSession, readForkMeta } from "../src/host/session/fork.js";
import { buildSessionTree, formatSessionTree } from "../src/host/session/tree.js";
import { parseFailureFilter, searchSessions } from "../src/host/session/search.js";
import { resumeAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MockAdapter } from "../src/model/mock.js";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

interface Sandbox {
  home: string;
  root: string;
  ws: string;
  ws2: string;
  cleanup: () => void;
}

const boxes: Sandbox[] = [];

function box(): Sandbox {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "auriga-session-ops-")));
  const home = join(base, "home");
  const ws = join(base, "ws");
  const ws2 = join(base, "ws2");
  mkdirSync(home, { recursive: true });
  mkdirSync(ws, { recursive: true });
  mkdirSync(ws2, { recursive: true });
  const b: Sandbox = { home, root: sessionRoot(home), ws, ws2, cleanup: () => rmSync(base, { recursive: true, force: true }) };
  boxes.push(b);
  return b;
}

afterEach(() => {
  for (const b of boxes.splice(0)) b.cleanup();
});

function seedSession(root: string, cwd: string, goal = "fix the failing test"): { id: string; path: string } {
  const store = new SessionStore({ cwd, root });
  const { id, path, log } = store.create();
  log.append({ type: "goal", message: { role: "user", content: goal } });
  log.append({ type: "model_call", elapsedMs: 10, requestBytes: 100, ok: true });
  const first = { id: "c1", name: "run_shell", arguments: { command: "npm test" } };
  log.append({ type: "assistant", message: { role: "assistant", content: "Running tests.", toolCalls: [first] } });
  log.append({ type: "tool_intent", call: first, effectId: "e1" });
  log.append({
    type: "tool_settled",
    call: first,
    effectId: "e1",
    result: { ok: false, output: "", truncated: false, error: "exit 1" },
  });
  const denied = { id: "c2", name: "run_shell", arguments: { command: "rm -rf /tmp/x" } };
  log.append({ type: "tool_intent", call: denied, effectId: "e2" });
  log.append({
    type: "tool_settled",
    call: denied,
    effectId: "e2",
    result: {
      ok: false,
      output: "",
      truncated: false,
      error: 'tool "run_shell" requires danger level 3, but the allowed maximum is 1',
    },
  });
  log.append({ type: "assistant", message: { role: "assistant", content: "Done." } });
  log.append({ type: "termination", term: { reason: "completed", turns: 2, lastOutput: "Done." } });
  return { id, path };
}

describe("session fork (AU-89)", () => {
  it("forks through an arbitrary line without modifying the original bytes", () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    const originalBytes = readFileSync(path);
    const fork = forkSession({ sourcePath: path, cwd: b.ws, root: b.root, parentSessionId: id, atLine: 5 });

    expect(readFileSync(path).equals(originalBytes)).toBe(true);
    expect(fork.id).not.toBe(id);
    expect(isSessionId(fork.id)).toBe(true);
    expect(fork.parentSessionId).toBe(id);
    expect(fork.forkEventLine).toBe(5);
    expect(fork.forkEventIndex).toBe(4);
    expect(fork.events).toBe(5);
    expect(fork.path).toBe(join(b.root, new SessionStore({ cwd: b.ws, root: b.root }).key, `${fork.id}.jsonl`));

    const forkContent = readFileSync(fork.path, "utf8");
    expect(verifyLogChain(forkContent).ok).toBe(true);
    expect(verifyLogChain(forkContent).chained).toBe(5);
    expect(forkContent).not.toContain("requires danger level");
    expect(readForkMeta(fork.path)).toMatchObject({
      version: 1,
      parentSessionId: id,
      forkEventLine: 5,
      forkEventIndex: 4,
    });
  });

  it("copies the whole log when --at is omitted and rejects an occupied new id", () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    const fork = forkSession({ sourcePath: path, cwd: b.ws, root: b.root, parentSessionId: id });
    expect(fork.events).toBe(9);
    expect(fork.forkEventLine).toBe(9);
    const loaded = FileEventLog.load(fork.path);
    expect(loaded.events).toHaveLength(9);
    expect(() =>
      forkSession({ sourcePath: path, cwd: b.ws, root: b.root, newId: fork.id }),
    ).toThrow(ForkRequestError);
    expect(() =>
      forkSession({ sourcePath: path, cwd: b.ws, root: b.root, atLine: 99 }),
    ).toThrow(/fork point line 99 is not a session event/);
  });

  it("refuses a corrupted source session and leaves it untouched", () => {
    const b = box();
    const { path } = seedSession(b.root, b.ws);
    const before = readFileSync(path, "utf8");
    writeFileSync(path, before.replace("fix the failing test", "edited after the fact"));
    const tampered = readFileSync(path, "utf8");
    expect(() => forkSession({ sourcePath: path, cwd: b.ws, root: b.root })).toThrow(ForkIntegrityError);
    expect(readFileSync(path, "utf8")).toBe(tampered);
    const files = new SessionStore({ cwd: b.ws, root: b.root }).files();
    expect(files).toHaveLength(1);
  });

  it("forks a legacy unchained prefix into a freshly chained valid session", () => {
    const b = box();
    const legacy = join(b.ws, "legacy.jsonl");
    writeFileSync(
      legacy,
      `${JSON.stringify({ type: "goal", message: { role: "user", content: "old goal" }, at: 1 })}\n` +
        `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: "old answer" }, at: 2 })}\n`,
    );
    const fork = forkSession({ sourcePath: legacy, cwd: b.ws, root: b.root });
    expect(verifyLogChain(readFileSync(fork.path, "utf8")).ok).toBe(true);
    expect(FileEventLog.load(fork.path).events).toHaveLength(2);
  });

  it("resumes a fork at a settled point without repeating settled effects", async () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    const fork = forkSession({ sourcePath: path, cwd: b.ws, root: b.root, parentSessionId: id, atLine: 5 });
    const log = FileEventLog.load(fork.path);
    expect(log.pendingEffects()).toEqual([]);

    let runs = 0;
    const registry = new MapToolRegistry();
    registry.register({
      name: "run_shell",
      description: "count calls",
      inputSchema: { type: "object" },
      dangerLevel: 3,
      async execute() {
        runs += 1;
        return { ok: true, output: "ran", truncated: false };
      },
    });
    const term = await resumeAgentLoop(
      {
        assembler: new FullReplayAssembler(),
        model: new MockAdapter([{ role: "assistant", content: "continued" }]),
        registry,
        executor: new DefaultToolExecutor(registry, 8000),
        config: { cwd: b.ws, maxTurns: 5, maxOutputTokens: 8000 },
        log,
      },
      "continue from the fork",
    );
    expect(term.reason).toBe("completed");
    expect(runs).toBe(0);
    expect(log.pendingEffects()).toEqual([]);
    expect(log.events.filter((e) => e.type === "tool_intent")).toHaveLength(1);
    expect(verifyLogChain(readFileSync(fork.path, "utf8")).ok).toBe(true);
  });

  it("executes an unsettled effect once when forked before its settle event", async () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    const fork = forkSession({ sourcePath: path, cwd: b.ws, root: b.root, parentSessionId: id, atLine: 4 });
    const log = FileEventLog.load(fork.path);
    expect(log.pendingEffects().map((p) => p.effectId)).toEqual(["e1"]);

    let runs = 0;
    const registry = new MapToolRegistry();
    registry.register({
      name: "run_shell",
      description: "count calls",
      inputSchema: { type: "object" },
      dangerLevel: 3,
      async execute() {
        runs += 1;
        return { ok: true, output: "ran once", truncated: false };
      },
    });
    const term = await resumeAgentLoop(
      {
        assembler: new FullReplayAssembler(),
        model: new MockAdapter([{ role: "assistant", content: "continued" }]),
        registry,
        executor: new DefaultToolExecutor(registry, 8000),
        config: { cwd: b.ws, maxTurns: 5, maxOutputTokens: 8000 },
        log,
      },
      "continue",
    );
    expect(term.reason).toBe("completed");
    expect(runs).toBe(1);
    expect(log.pendingEffects()).toEqual([]);
  });
});

describe("session tree (AU-89)", () => {
  it("shows parent-child relationships, integrity and the current branch", () => {
    const b = box();
    const parent = seedSession(b.root, b.ws);
    const sibling = seedSession(b.root, b.ws, "unrelated root");
    const child = forkSession({ sourcePath: parent.path, cwd: b.ws, root: b.root, parentSessionId: parent.id, atLine: 5 });
    const grandchild = forkSession({ sourcePath: child.path, cwd: b.ws, root: b.root, parentSessionId: child.id, atLine: 3 });
    // Pin mtimes so the newest/current branch is deterministic.
    const now = Date.now() / 1000;
    utimesSync(parent.path, now - 300, now - 300);
    utimesSync(sibling.path, now - 200, now - 200);
    utimesSync(child.path, now - 100, now - 100);
    utimesSync(grandchild.path, now, now);

    const report = buildSessionTree({ cwd: b.ws, root: b.root });
    expect(report.currentSessionId).toBe(grandchild.id);
    const parentNode = report.sessions.find((n) => n.sessionId === parent.id)!;
    const childNode = report.sessions.find((n) => n.sessionId === child.id)!;
    const grandNode = report.sessions.find((n) => n.sessionId === grandchild.id)!;
    const sibNode = report.sessions.find((n) => n.sessionId === sibling.id)!;
    expect(parentNode.children).toEqual([child.id]);
    expect(childNode.parentSessionId).toBe(parent.id);
    expect(childNode.children).toEqual([grandchild.id]);
    expect(childNode.forkEventLine).toBe(5);
    expect(parentNode.integrity.ok).toBe(true);
    expect(grandNode.current).toBe(true);
    expect(grandNode.branch).toBe(true);
    expect(childNode.branch).toBe(true);
    expect(parentNode.branch).toBe(true);
    expect(sibNode.branch).toBe(false);
    expect(sibNode.current).toBe(false);

    const text = formatSessionTree(report);
    expect(text).toContain(`${parent.id} [ok]`);
    expect(text).toContain(`fork@line 5`);
    expect(text).toContain(`← current`);
    expect(text).toContain("└─ ");
  });

  it("marks a corrupted session FAILED using the shared integrity check", () => {
    const b = box();
    const parent = seedSession(b.root, b.ws);
    writeFileSync(parent.path, readFileSync(parent.path, "utf8").replace("fix the failing test", "tampered"));
    const report = buildSessionTree({ cwd: b.ws, root: b.root });
    expect(report.sessions[0]!.integrity.ok).toBe(false);
    expect(formatSessionTree(report)).toContain("[FAILED]");
  });

  it("filters by project and falls back to newest for the current marker", () => {
    const b = box();
    const a = seedSession(b.root, b.ws, "project one");
    const c = seedSession(b.root, b.ws2, "project two");
    const report = buildSessionTree({ cwd: b.ws, root: b.root, project: b.ws2 });
    expect(report.sessions.map((n) => n.sessionId)).toEqual([c.id]);
    expect(report.currentSessionId).toBe(c.id);
    expect(report.sessions.some((n) => n.sessionId === a.id)).toBe(false);
  });
});

describe("session search (AU-89)", () => {
  it("finds messages, tool errors and permission denials with exact lines", () => {
    const b = box();
    const { id } = seedSession(b.root, b.ws);

    const message = searchSessions({ cwd: b.ws, root: b.root, query: "failing test" });
    expect(message.matches).toEqual([
      expect.objectContaining({ sessionId: id, line: 1, eventType: "goal", snippet: expect.stringContaining("failing test") }),
    ]);

    const permission = searchSessions({ cwd: b.ws, root: b.root, failures: ["permission"] });
    expect(permission.matches).toHaveLength(1);
    expect(permission.matches[0]).toMatchObject({
      sessionId: id,
      line: 7,
      eventType: "tool_settled",
      failureTypes: ["tool", "permission"],
    });

    const tool = searchSessions({ cwd: b.ws, root: b.root, failures: ["tool"] });
    expect(tool.matches.map((m) => m.line)).toEqual([5, 7]);
    expect(tool.matches[0]!.snippet).toContain("exit 1");
  });

  it("filters by project, time window and failure category", () => {
    const b = box();
    const one = seedSession(b.root, b.ws, "alpha goal");
    const two = seedSession(b.root, b.ws2, "beta goal");
    // Add a model failure to the second session.
    const store2 = new SessionStore({ cwd: b.ws2, root: b.root });
    const log2 = store2.load(two.id);
    log2.append({ type: "model_call", elapsedMs: 20, requestBytes: 100, ok: false, error: "HTTP 500" });
    const old = new Date(Date.now() - 10 * 86_400_000);
    utimesSync(one.path, old, old);

    const project2 = searchSessions({ cwd: b.ws, root: b.root, project: b.ws2, query: "beta" });
    expect(project2.matches).toEqual([expect.objectContaining({ sessionId: two.id })]);
    expect(project2.scanned).toBe(1);
    const project1 = searchSessions({ cwd: b.ws, root: b.root, project: b.ws, query: "beta" });
    expect(project1.matches).toEqual([]);

    const recent = searchSessions({ cwd: b.ws, root: b.root, query: "goal", sinceCutoff: Date.now() - 86_400_000 });
    expect(recent.matches.map((m) => m.sessionId)).toEqual([two.id]);

    const modelFailures = searchSessions({ cwd: b.ws, root: b.root, failures: ["model"] });
    expect(modelFailures.matches).toHaveLength(1);
    expect(modelFailures.matches[0]).toMatchObject({ sessionId: two.id, eventType: "model_call" });
  });

  it("validates failure filters and rejects an empty search", () => {
    expect(parseFailureFilter("permission, tool")).toEqual(["permission", "tool"]);
    expect(parseFailureFilter("any")).toEqual(["any"]);
    expect(() => parseFailureFilter("nope")).toThrow(/unknown category/);
    const b = box();
    expect(() => searchSessions({ cwd: b.ws, root: b.root })).toThrow(/needs a query or --failure/);
  });
});

describe("sessions subcommands CLI (AU-89)", () => {
  it("forks via CLI without changing the original and verifies the new branch", { timeout: 60000 }, async () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    const original = readFileSync(path);
    const res = await runCli(
      ["sessions", "fork", id, "--at", "5", "--json"],
      isolatedEnv(b.home),
      b.ws,
    );
    expect(res.code).toBe(0);
    const fork = JSON.parse(res.stdout) as {
      sessionId: string;
      parentSessionId: string;
      forkEventLine: number;
      events: number;
      path: string;
      verified: boolean;
    };
    expect(fork).toMatchObject({
      parentSessionId: id,
      forkEventLine: 5,
      events: 5,
      verified: true,
    });
    expect(readFileSync(path).equals(original)).toBe(true);

    const verify = await runCli(["sessions", "verify", fork.sessionId], isolatedEnv(b.home), b.ws);
    expect(verify.code).toBe(0);
    expect(verify.stdout).toContain("5 line(s) chained");

    const tree = await runCli(["sessions", "tree", fork.sessionId, "--json"], isolatedEnv(b.home), b.ws);
    expect(tree.code).toBe(0);
    const report = JSON.parse(tree.stdout) as {
      currentSessionId: string;
      roots: string[];
      sessions: { sessionId: string; parentSessionId?: string; children: string[]; current: boolean }[];
    };
    expect(report.currentSessionId).toBe(fork.sessionId);
    const child = report.sessions.find((n) => n.sessionId === fork.sessionId)!;
    expect(child.parentSessionId).toBe(id);
    expect(child.current).toBe(true);
  });

  it("searches via CLI with query, failure, project and JSON output", async () => {
    const b = box();
    const { id } = seedSession(b.root, b.ws);
    seedSession(b.root, b.ws2, "other project goal");

    const query = await runCli(["sessions", "search", "failing", "test", "--json"], isolatedEnv(b.home), b.ws);
    expect(query.code).toBe(0);
    const q = JSON.parse(query.stdout) as { matches: { sessionId: string; line: number; eventType: string }[] };
    expect(q.matches).toEqual([expect.objectContaining({ sessionId: id, line: 1, eventType: "goal" })]);

    const denied = await runCli(
      ["sessions", "search", "--failure", "permission", "--project", b.ws, "--json"],
      isolatedEnv(b.home),
      b.ws,
    );
    expect(denied.code).toBe(0);
    const d = JSON.parse(denied.stdout) as { matches: { sessionId: string; line: number; failureTypes: string[] }[] };
    expect(d.matches).toEqual([
      expect.objectContaining({ sessionId: id, line: 7, failureTypes: ["tool", "permission"] }),
    ]);

    const text = await runCli(["sessions", "search", "failing"], isolatedEnv(b.home), b.ws);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(`${id}:1`);
    expect(text.stdout).toContain("found 1 match");
  });

  it("renders text tree and refuses bad fork/search usage", async () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    const fork = forkSession({ sourcePath: path, cwd: b.ws, root: b.root, parentSessionId: id, atLine: 5 });
    const tree = await runCli(["sessions", "tree", fork.id], isolatedEnv(b.home), b.ws);
    expect(tree.code).toBe(0);
    expect(tree.stdout).toContain(`fork@line 5`);
    expect(tree.stdout).toContain(`← current`);
    expect(tree.stdout).toContain(id);

    const badSearch = await runCli(["sessions", "search"], isolatedEnv(b.home), b.ws);
    expect(badSearch.code).toBe(2);
    expect(badSearch.stderr).toContain("needs a query or --failure");
    const badFailure = await runCli(["sessions", "search", "x", "--failure", "nope"], isolatedEnv(b.home), b.ws);
    expect(badFailure.code).toBe(2);
    expect(badFailure.stderr).toContain("unknown category");
    const badAt = await runCli(["sessions", "fork", id, "--at", "0"], isolatedEnv(b.home), b.ws);
    expect(badAt.code).toBe(2);
    expect(badAt.stderr).toContain("--at: expected a positive integer");
  });

  it("exits 1 when fork refuses a tampered session", async () => {
    const b = box();
    const { id, path } = seedSession(b.root, b.ws);
    writeFileSync(path, readFileSync(path, "utf8").replace("fix the failing test", "tampered"));
    const res = await runCli(["sessions", "fork", id], isolatedEnv(b.home), b.ws);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("integrity verification");
  });
});
