import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateSpread, passTotals, type EvalSummary } from "../src/eval/runner.js";
import {
  appendHistoryEntry,
  compareHistoryEntries,
  formatHistory,
  historyEntryFromSummary,
  historyRows,
  previousEntryFor,
  readHistory,
  summaryFromHistory,
  type EvalHistoryEntry,
} from "../src/eval/history.js";

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

function summary(options: { passTurns: number[]; passElapsed: number[]; passTokens?: number[]; passRate?: number }): EvalSummary {
  const { passTurns, passElapsed, passTokens } = options;
  const passRate = options.passRate ?? 1;
  const usage = passTokens ? { promptTokens: 0, completionTokens: 0, totalTokens: Math.round(mean(passTokens)) } : undefined;
  const samples = passTurns.map((turns, i) => ({
    passed: true,
    turns,
    elapsedMs: passElapsed[i]!,
    attempts: 1,
    timedOut: false,
    ...(passTokens ? { usage: { promptTokens: 0, completionTokens: 0, totalTokens: passTokens[i]! } } : {}),
  }));
  return {
    passRate,
    totalTurns: Math.round(mean(passTurns) * 10) / 10,
    totalElapsedMs: Math.round(mean(passElapsed)),
    ...(usage ? { totalUsage: usage } : {}),
    results: [
      {
        caseName: "case",
        passed: passRate === 1,
        turns: mean(passTurns),
        elapsedMs: mean(passElapsed),
        attempts: passTurns.length,
        timedOut: false,
        ...(usage ? { usage } : {}),
        ...(passTurns.length > 1 ? { passRate, samples } : {}),
      },
    ],
  };
}

const entryOf = (s: EvalSummary, at: string, set = "evals/x.json"): EvalHistoryEntry =>
  historyEntryFromSummary(s, { set, auriga: "0.4.0", commit: "abc1234", model: { kind: "openai", model: "m" }, at });

describe("history entries", () => {
  it("records an unsampled run without per-pass totals", () => {
    const entry = entryOf(summary({ passTurns: [12], passElapsed: [1500], passTokens: [900] }), "2026-12-25T10:00:00.000Z");
    expect(entry).toMatchObject({ version: 1, runs: 1, passRate: 1, totalTurns: 12, totalElapsedMs: 1500, totalTokens: 900 });
    expect(entry.passes).toBeUndefined();
  });

  it("records per-pass totals for a sampled run", () => {
    const s = summary({ passTurns: [10, 11, 12], passElapsed: [1000, 1100, 1200], passTokens: [500, 600, 700] });
    const entry = entryOf(s, "2026-12-25T10:00:00.000Z");
    expect(entry.runs).toBe(3);
    expect(entry.passes).toEqual({ runs: 3, turns: [10, 11, 12], elapsedMs: [1000, 1100, 1200], tokens: [500, 600, 700] });
    // The reconstruction feeds the same noise/spread code the live comparison uses.
    expect(passTotals(summaryFromHistory(entry))).toEqual(entry.passes);
    expect(estimateSpread(summaryFromHistory(entry))).toEqual(estimateSpread(s));
  });

  it("leaves tokens out of a sampled entry when any sample stayed silent", () => {
    const s = summary({ passTurns: [10, 11], passElapsed: [100, 110] });
    const entry = entryOf(s, "2026-12-25T10:00:00.000Z");
    expect(entry.passes).toEqual({ runs: 2, turns: [10, 11], elapsedMs: [100, 110] });
    expect(passTotals(summaryFromHistory(entry))?.tokens).toBeUndefined();
  });

  it("round-trips through the JSONL index", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-history-"));
    try {
      const path = join(dir, "nested", "eval-history.jsonl");
      const one = entryOf(summary({ passTurns: [10, 11, 12], passElapsed: [100, 110, 120] }), "2026-12-25T10:00:00.000Z");
      const two = entryOf(summary({ passTurns: [9, 10, 11], passElapsed: [90, 100, 110] }), "2026-12-25T11:00:00.000Z");
      appendHistoryEntry(path, one);
      appendHistoryEntry(path, two);
      expect(readHistory(path)).toEqual([one, two]);
      expect(previousEntryFor([one, two], "evals/x.json")).toEqual(two);
      expect(previousEntryFor([one, two], "evals/other.json")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the file and line of a malformed entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-history-"));
    try {
      const path = join(dir, "hist.jsonl");
      const good = entryOf(summary({ passTurns: [10], passElapsed: [100] }), "2026-12-25T10:00:00.000Z");
      writeFileSync(path, `${JSON.stringify(good)}\n{not json}\n`);
      expect(() => readHistory(path)).toThrow(`${path}:2`);
      writeFileSync(path, `${JSON.stringify(good)}\n{"hello":1}\n`);
      expect(() => readHistory(path)).toThrow(`${path}:2`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns nothing for a missing history file", () => {
    expect(readHistory(join(tmpdir(), "auriga-no-such-history-file.jsonl"))).toEqual([]);
  });
});

describe("history trend verdicts", () => {
  const base = entryOf(
    summary({ passTurns: [10, 10.2, 9.8], passElapsed: [1000, 1020, 980] }),
    "2026-12-25T10:00:00.000Z",
  );

  it("reads a same-version rerun that moved within noise as equal, and shows the band", () => {
    const rerun = entryOf(
      summary({ passTurns: [10.1, 9.9, 10.05], passElapsed: [1010, 990, 1005] }),
      "2026-12-25T11:00:00.000Z",
    );
    const judgement = compareHistoryEntries(base, rerun);
    expect(judgement.verdict).toBe("equal");
    expect(judgement.noise).toBeDefined();
    expect(judgement.noise!.runs).toEqual({ baseline: 3, candidate: 3 });
  });

  it("reads a cost move beyond tolerance and noise as a regression", () => {
    const regressed = entryOf(
      summary({ passTurns: [14, 14.2, 13.8], passElapsed: [1400, 1420, 1380] }),
      "2026-12-25T11:00:00.000Z",
    );
    const judgement = compareHistoryEntries(base, regressed);
    expect(judgement.verdict).toBe("worse");
    expect(judgement.costRegressed).toBe(true);
  });

  it("reads a pass-rate drop as worse even when the run is cheaper", () => {
    const dropped = entryOf(
      summary({ passTurns: [5, 5, 5], passElapsed: [500, 500, 500], passRate: 0.667 }),
      "2026-12-25T11:00:00.000Z",
    );
    const judgement = compareHistoryEntries(base, dropped);
    expect(judgement.verdict).toBe("worse");
    expect(judgement.reasons.join(" ")).toContain("pass rate down");
  });

  it("falls back to the tolerance alone when neither run was sampled", () => {
    const single = (turns: number, elapsed: number, at: string) =>
      entryOf(summary({ passTurns: [turns], passElapsed: [elapsed] }), at);
    const before = single(10, 1000, "2026-12-25T10:00:00.000Z");
    expect(compareHistoryEntries(before, single(10.5, 1050, "2026-12-25T11:00:00.000Z"))).toMatchObject({ verdict: "equal" });
    const judgement = compareHistoryEntries(before, single(13, 1400, "2026-12-25T11:00:00.000Z"));
    expect(judgement.verdict).toBe("worse");
    expect(judgement.noise).toBeUndefined();
  });

  it("groups by set and judges each row against the previous row of the same set", () => {
    const second = entryOf(summary({ passTurns: [10.1], passElapsed: [1000] }), "2026-12-25T11:00:00.000Z");
    const otherSet = entryOf(summary({ passTurns: [3], passElapsed: [300] }), "2026-12-25T12:00:00.000Z", "evals/y.json");
    const rows = historyRows([base, second, otherSet]);
    expect(rows.map((g) => g.set)).toEqual(["evals/x.json", "evals/y.json"]);
    expect(rows[0]!.rows).toHaveLength(2);
    expect(rows[0]!.rows[0]!.judgement).toBeUndefined();
    expect(rows[0]!.rows[1]!.judgement?.verdict).toBe("equal");
    expect(rows[1]!.rows[0]!.judgement).toBeUndefined();

    const text = formatHistory(rows);
    expect(text).toContain("set: evals/x.json");
    expect(text).toContain("(first)");
    expect(text).toContain("equal");
    expect(text).toContain("set: evals/y.json");
  });

  it("shows the recorded report path in the JSON view", () => {
    const entry = historyEntryFromSummary(summary({ passTurns: [1], passElapsed: [1] }), {
      set: "evals/x.json",
      auriga: "0.4.0",
      report: ".auriga/x.json",
      at: "2026-12-25T10:00:00.000Z",
    });
    expect(JSON.stringify(historyRows([entry]))).toContain(".auriga/x.json");
  });
});