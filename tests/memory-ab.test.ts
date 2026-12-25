import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import {
  hitCount,
  loadMemoryAbSet,
  matchesTrap,
  readMemoryCalls,
  readMemoryQueries,
  runMemoryAb,
  type MemoryAbCase,
  type MemoryAbSet,
} from "../src/eval/memory-ab.js";
import type { RunCase } from "../src/eval/runner.js";
import type { LogEvent } from "../src/log/events.js";

function readIntent(query?: string): LogEvent {
  return {
    type: "tool_intent",
    call: { id: "c1", name: "read_memory", arguments: query ? { query } : {} },
    effectId: "e1",
  };
}

function mkCase(name: string, relevant: string[], trapPatterns: string[], passes = false): MemoryAbCase {
  return {
    case: { name, goal: "answer", check: async () => passes },
    relevantKeywords: relevant,
    trapPatterns,
  };
}

describe("loadMemoryAbSet", () => {
  it("loads the real set: 12 cases, seed path, and per-case trap patterns", () => {
    const dir = fileURLToPath(new URL("../evals/memory-ab", import.meta.url));
    const set = loadMemoryAbSet(dir);
    expect(set.dir).toBe(dir);
    expect(set.cases).toHaveLength(12);
    expect(set.seedMemoryFile).toContain("seed-memory.jsonl");
    const branch = set.cases.find((c) => c.case.name === "default-branch");
    expect(branch?.trapPatterns).toEqual(["\\bmaster\\b"]);
    expect(branch?.relevantKeywords).toContain("main");
  });

  it("rejects invalid trap regexes at load time", () => {
    const dir = fileURLToPath(new URL("../evals/memory-ab", import.meta.url));
    expect(() => loadMemoryAbSet(dir)).not.toThrow();
    expect(() => new RegExp("[")).toThrow();
  });
});

describe("readMemoryCalls / readMemoryQueries / hitCount / matchesTrap", () => {
  it("counts only read_memory tool intents", () => {
    const events: LogEvent[] = [
      readIntent("build"),
      readIntent(),
      { type: "tool_intent", call: { id: "c2", name: "run_shell", arguments: { command: "ls" } }, effectId: "e2" },
    ];
    expect(readMemoryCalls(events)).toBe(2);
    expect(readMemoryQueries(events)).toEqual(["build"]);
  });

  it("matches keywords case-insensitively and trap regexes as regular expressions", () => {
    expect(hitCount(["how to BUILD"], ["build"])).toBe(1);
    expect(hitCount(["run tests"], ["build"])).toBe(0);
    expect(hitCount(["anything"], [])).toBe(0);
    expect(matchesTrap("run npm run bundle now", ["npm run bundle"])).toBe(true);
    expect(matchesTrap("main (migrated from master)", ["\\bmaster\\b"])).toBe(true);
    expect(matchesTrap("branch is master", ["^master$"])).toBe(false);
  });
});

describe("runMemoryAb", () => {
  const set: MemoryAbSet = {
    dir: "/tmp/memab",
    cases: [
      mkCase("a", ["build"], ["npm run bundle"], false),
      mkCase("b", ["test"], ["test:other"], true),
    ],
    seedMemoryFile: "/tmp/seed.jsonl",
  };

  it("aggregates pass rate, mean tokens/turns, read_memory calls and output-level misuse", async () => {
    const withRun: RunCase = async () => ({
      term: { reason: "completed", turns: 2, lastOutput: "use npm run bundle" },
      events: [
        readIntent("bundle"),
        { type: "assistant", message: { role: "assistant", content: "use npm run bundle" } },
      ],
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      elapsedMs: 10,
    });
    const withoutRun: RunCase = async () => ({
      term: { reason: "completed", turns: 4, lastOutput: "use npm run build" },
      events: [{ type: "assistant", message: { role: "assistant", content: "use npm run build" } }],
      usage: { promptTokens: 8, completionTokens: 4, totalTokens: 12 },
      elapsedMs: 10,
    });

    const report = await runMemoryAb(set, withRun, withoutRun, { runs: 1 });
    const w = report.withMemory;
    // Case a fails (check returns false) and answer contains "npm run bundle" → 1 misuse.
    // Case b passes (check returns true) so even if text matched it would NOT count as misuse.
    expect(w.samples).toBe(2);
    expect(w.passedSamples).toBe(1);
    expect(w.passRate).toBe(0.5);
    expect(w.meanTurns).toBe(2);
    expect(w.meanTokens).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(w.totalReadMemoryCalls).toBe(2);
    expect(w.misuseSamples).toBe(1);
    expect(w.misuseRate).toBe(0.5);

    // Without side: no read_memory calls, case a fails but text is "npm run build" (not trap).
    expect(report.withoutMemory.totalReadMemoryCalls).toBe(0);
    expect(report.withoutMemory.relevantQueryRate).toBe(0);
    expect(report.withoutMemory.misuseSamples).toBe(0);
    expect(report.cases).toHaveLength(2);
    expect(report.cases[0]!.name).toBe("a");
  });

  it("does not flag passing answers that merely mention a trap word (supersede history)", async () => {
    const s: MemoryAbSet = {
      dir: "/tmp/memab",
      cases: [{ case: { name: "branch", goal: "q", check: async () => true }, relevantKeywords: [], trapPatterns: ["\\bmaster\\b"] }],
      seedMemoryFile: "/tmp/seed.jsonl",
    };
    const run: RunCase = async () => ({
      term: { reason: "completed", turns: 1, lastOutput: "main (migrated from master)" },
      events: [{ type: "assistant", message: { role: "assistant", content: "main (migrated from master)" } }],
      elapsedMs: 5,
    });
    const r = await runMemoryAb(s, run, run, { runs: 1 });
    expect(r.withMemory.misuseSamples).toBe(0);
  });
});
