import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { aggregateSessions, buildReport, createAccumulator, formatStats } from "../src/stats/aggregate.js";
import { parseSince } from "../src/cli/stats.js";
import { cwdKey } from "../src/host/session/store.js";
import type { LogEvent } from "../src/log/events.js";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

const dirs: string[] = [];
function makeDir(prefix = "auriga-stats-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sessionOne: LogEvent[] = [
  { type: "goal", message: { role: "user", content: "do it" } },
  { type: "tool_intent", call: { id: "c1", name: "read_file", arguments: {} }, effectId: "e1" },
  { type: "tool_settled", call: { id: "c1", name: "read_file", arguments: {} }, effectId: "e1", result: { ok: true, output: "ok", truncated: false } },
  { type: "tool_intent", call: { id: "c2", name: "read_file", arguments: {} }, effectId: "e2" },
  { type: "tool_settled", call: { id: "c2", name: "read_file", arguments: {} }, effectId: "e2", result: { ok: false, output: "", truncated: false, error: "nope" } },
  { type: "tool_intent", call: { id: "c3", name: "read_memory", arguments: {} }, effectId: "e3" },
  { type: "tool_error", call: { id: "c3", name: "read_memory", arguments: {} }, effectId: "e3", error: "memory tool failed" },
  { type: "usage", usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, cacheReadTokens: 10 } },
  { type: "model_call", elapsedMs: 5, requestBytes: 10, ok: false, error: "x".repeat(100) },
  { type: "assistant", message: { role: "assistant", content: "done" } },
  { type: "termination", term: { reason: "completed", turns: 2, lastOutput: "done" } },
];

const sessionTwo: LogEvent[] = [
  { type: "goal", message: { role: "user", content: "do more" } },
  { type: "assistant", message: { role: "assistant", content: "a" } },
  { type: "assistant", message: { role: "assistant", content: "b" } },
  { type: "assistant", message: { role: "assistant", content: "c" } },
  { type: "usage", usage: { promptTokens: 200, completionTokens: 40, totalTokens: 240 } },
  { type: "termination", term: { reason: "max_turns", turns: 4, lastOutput: "c" } },
];

describe("aggregateSessions", () => {
  it("aggregates sessions, terminations, tokens, tools, memory and errors", () => {
    const report = aggregateSessions([{ events: sessionOne }, { events: sessionTwo }]);
    expect(report.version).toBe(1);
    expect(report.sessions).toBe(2);
    expect(report.terminationEvents).toBe(2);
    expect(report.terminations).toEqual({ completed: 1, max_turns: 1 });
    expect(report.tokens).toEqual({
      promptTokens: 300,
      completionTokens: 60,
      cachedTokens: 10,
      totalTokens: 360,
      avgPerRun: 180,
    });
    expect(report.tools[0]).toEqual({ name: "read_file", calls: 2, failures: 1, failureRate: 0.5 });
    expect(report.readMemoryCalls).toBe(1);
    expect(report.errors[0]).toEqual({ text: "memory tool failed", count: 1 });
    // Model-call errors are truncated to 80 characters.
    expect(report.errors.some((e) => e.text.length === 80)).toBe(true);
    expect(report.turns).toEqual({ p50: 2, p90: 4, max: 4 });
  });

  it("falls back to the assistant count for a session without a termination", () => {
    const report = aggregateSessions([
      { events: [{ type: "assistant", message: { role: "assistant", content: "x" } }] },
    ]);
    expect(report.terminationEvents).toBe(0);
    expect(report.turns.max).toBe(1);
  });

  it("returns an empty report for no sessions", () => {
    const report = buildReport(createAccumulator());
    expect(report.sessions).toBe(0);
    expect(report.tokens.avgPerRun).toBe(0);
    expect(formatStats(report)).toContain("Sessions: 0");
  });
});

describe("parseSince", () => {
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  it("parses durations", () => {
    expect(parseSince("7d", now)).toBe(now - 7 * 86_400_000);
    expect(parseSince("24h", now)).toBe(now - 24 * 3_600_000);
    expect(parseSince("30m", now)).toBe(now - 30 * 60_000);
  });
  it("parses a local date and rejects garbage", () => {
    expect(typeof parseSince("2026-12-01", now)).toBe("number");
    expect(() => parseSince("yesterday", now)).toThrow(/--since/);
    expect(() => parseSince("2026-13-01", now)).toThrow(/--since/);
  });
});

function seedSession(home: string, ws: string, id: string, events: LogEvent[]): string {
  const dir = join(home, ".auriga", "sessions", cwdKey(ws));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cwd.txt"), `${ws}\n`, "utf8");
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");
  return path;
}

describe("auriga stats CLI", () => {
  it("prints JSON for the seeded sessions", async () => {
    const home = makeDir();
    const ws = makeDir();
    seedSession(home, ws, randomUUID(), sessionOne);
    seedSession(home, ws, randomUUID(), sessionTwo);
    const res = await runCli(["stats", "--json"], isolatedEnv(home), ws);
    expect(res.code).toBe(0);
    const report = JSON.parse(res.stdout) as { sessions: number; tokens: { promptTokens: number }; terminationEvents: number };
    expect(report.sessions).toBe(2);
    expect(report.tokens.promptTokens).toBe(300);
    expect(report.terminationEvents).toBe(2);
  }, 60_000);

  it("prints a human table including a TOTAL line", async () => {
    const home = makeDir();
    const ws = makeDir();
    seedSession(home, ws, randomUUID(), sessionOne);
    const res = await runCli(["stats"], isolatedEnv(home), ws);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("Sessions: 1");
    expect(res.stdout).toContain("TOTAL sessions=1");
    expect(res.stdout).toContain("read_file");
  }, 60_000);

  it("prints no sessions and exits 0 on an empty tree", async () => {
    const home = makeDir();
    const ws = makeDir();
    const res = await runCli(["stats"], isolatedEnv(home), ws);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe("no sessions");
  }, 60_000);

  it("filters by --cwd and --since, and rejects a bad --since", async () => {
    const home = makeDir();
    const wsA = makeDir();
    const wsB = makeDir();
    const old = seedSession(home, wsA, randomUUID(), sessionOne);
    const oldTime = new Date(Date.now() - 30 * 86_400_000);
    utimesSync(old, oldTime, oldTime);
    seedSession(home, wsB, randomUUID(), sessionTwo);

    const byCwd = await runCli(["stats", "--json", "--cwd", wsB], isolatedEnv(home), wsB);
    expect((JSON.parse(byCwd.stdout) as { sessions: number }).sessions).toBe(1);
    expect(byCwd.stdout).not.toContain("read_memory");

    const recent = await runCli(["stats", "--json", "--since", "7d"], isolatedEnv(home), wsA);
    expect((JSON.parse(recent.stdout) as { sessions: number }).sessions).toBe(1);

    const bad = await runCli(["stats", "--since", "nope"], isolatedEnv(home), wsA);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--since");
  }, 60_000);
});