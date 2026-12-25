import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { compareEval, passTotals } from "./runner.js";
import type { EvalSummary, PassTotals } from "./runner.js";
import { DEFAULT_COST_POLICY, judgeEvalDiff } from "./verdict.js";
import type { CostPolicy, EvalJudgement } from "./verdict.js";

/**
 * Regression history index (AU-87).
 *
 * One JSON line per finished eval run: version, commit, model, set and the
 * numbers a trend is read from (pass rate, turns, tokens, elapsed) plus the
 * per-pass totals behind a sampled run. The per-pass totals are what lets a
 * later `auriga history` rebuild the same run-to-run noise band the A/B verdict
 * uses, so two runs of the same version can be told apart as "code regressed"
 * or "the model moved within its own noise".
 *
 * The index is a few hundred bytes per run; full reports stay wherever
 * `--eval-out` put them and the entry records that path.
 */

export interface HistoryModelDescriptor {
  kind: string;
  model?: string;
  endpoint?: string;
}

export interface EvalHistoryEntry {
  version: 1;
  /** ISO timestamp of when the run finished. */
  at: string;
  /** Eval set path as given to the command. */
  set: string;
  /** Auriga version that produced the run. */
  auriga: string;
  /** Short git HEAD the run was made from, when the cwd is a git repo. */
  commit?: string;
  model?: HistoryModelDescriptor;
  /** Samples per case. */
  runs: number;
  passRate: number;
  totalTurns: number;
  totalElapsedMs: number;
  totalTokens?: number;
  /** Per-pass totals of a sampled run; lets a later comparison measure noise. */
  passes?: PassTotals;
  /** Report file written by `--eval-out`, when there was one. */
  report?: string;
}

export interface HistoryEntryOptions {
  set: string;
  auriga: string;
  commit?: string;
  model?: HistoryModelDescriptor;
  report?: string;
  /** Override the timestamp (tests). */
  at?: string;
  /** Override `cwd` for the git commit lookup. */
  cwd?: string;
}

/** Short HEAD of the git repo at `cwd`, or undefined outside a repo. */
export function gitHead(cwd: string): string | undefined {
  try {
    const out = execFileSync("git", ["-C", cwd, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

/** Compress a finished run into one index line. */
export function historyEntryFromSummary(summary: EvalSummary, options: HistoryEntryOptions): EvalHistoryEntry {
  const passes = passTotals(summary);
  const totalTokens = summary.totalUsage?.totalTokens;
  return {
    version: 1,
    at: options.at ?? new Date().toISOString(),
    set: options.set,
    auriga: options.auriga,
    ...(options.commit !== undefined ? { commit: options.commit } : {}),
    ...(options.model !== undefined ? { model: { ...options.model } } : {}),
    runs: passes?.runs ?? 1,
    passRate: summary.passRate,
    totalTurns: summary.totalTurns,
    totalElapsedMs: summary.totalElapsedMs,
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(passes
      ? {
          passes: {
            runs: passes.runs,
            turns: [...passes.turns],
            elapsedMs: [...passes.elapsedMs],
            ...(passes.tokens ? { tokens: [...passes.tokens] } : {}),
          },
        }
      : {}),
    ...(options.report !== undefined ? { report: options.report } : {}),
  };
}

/**
 * Rebuild the summary shape the verdict code expects from a history entry.
 * The entry keeps set-level numbers and per-pass totals, not per-case rows, so
 * the synthetic summary has one row carrying the recorded passes: enough for
 * `compareEval`, `passTotals` and therefore the noise band to work unchanged.
 */
export function summaryFromHistory(entry: EvalHistoryEntry): EvalSummary {
  const totalUsage =
    entry.totalTokens !== undefined
      ? { promptTokens: 0, completionTokens: 0, totalTokens: entry.totalTokens }
      : undefined;
  const passUsage = (i: number) => {
    const tokens = entry.passes?.tokens?.[i];
    return tokens !== undefined ? { promptTokens: 0, completionTokens: 0, totalTokens: tokens } : undefined;
  };
  const base = {
    caseName: "(all cases)",
    passed: entry.passRate === 1,
    turns: entry.totalTurns,
    elapsedMs: entry.totalElapsedMs,
    attempts: entry.runs,
    timedOut: false,
    ...(totalUsage ? { usage: totalUsage } : {}),
  };
  const result = entry.passes
    ? {
        ...base,
        samples: entry.passes.turns.map((turns, i) => {
          const usage = passUsage(i);
          return {
            passed: true,
            turns,
            elapsedMs: entry.passes!.elapsedMs[i] ?? 0,
            attempts: 1,
            timedOut: false,
            ...(usage ? { usage } : {}),
          };
        }),
      }
    : base;
  return {
    passRate: entry.passRate,
    totalTurns: entry.totalTurns,
    totalElapsedMs: entry.totalElapsedMs,
    ...(totalUsage ? { totalUsage } : {}),
    results: [result],
  };
}

/** Verdict of `current` against an earlier entry of the same set, noise-aware when sampled. */
export function compareHistoryEntries(
  baseline: EvalHistoryEntry,
  current: EvalHistoryEntry,
  policy: CostPolicy = DEFAULT_COST_POLICY,
): EvalJudgement {
  return judgeEvalDiff(compareEval(summaryFromHistory(baseline), summaryFromHistory(current)), policy);
}

export function appendHistoryEntry(path: string, entry: EvalHistoryEntry): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
}

function isEntry(value: unknown): value is EvalHistoryEntry {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    v.version === 1 &&
    typeof v.set === "string" &&
    typeof v.at === "string" &&
    typeof v.passRate === "number" &&
    typeof v.totalTurns === "number" &&
    typeof v.totalElapsedMs === "number"
  );
}

/** Read a history file; a malformed line names itself instead of failing silently. */
export function readHistory(path: string): EvalHistoryEntry[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const out: EvalHistoryEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      throw new Error(`corrupt eval history at ${path}:${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!isEntry(parsed)) throw new Error(`unrecognised eval history entry at ${path}:${i + 1} (expected version 1)`);
    out.push(parsed);
  }
  return out;
}

/** Last entry recorded for `set` (before the one being appended). */
export function previousEntryFor(entries: readonly EvalHistoryEntry[], set: string): EvalHistoryEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]!.set === set) return entries[i];
  }
  return undefined;
}

export interface HistoryRow {
  index: number;
  entry: EvalHistoryEntry;
  /** Judgement against the previous entry of the same set, when there is one. */
  judgement?: EvalJudgement;
}

/** Group entries by set (file order kept inside each group) and judge each against its predecessor. */
export function historyRows(entries: readonly EvalHistoryEntry[], filter?: { set?: string }): { set: string; rows: HistoryRow[] }[] {
  const groups = new Map<string, EvalHistoryEntry[]>();
  for (const e of entries) {
    if (filter?.set !== undefined && e.set !== filter.set) continue;
    const list = groups.get(e.set) ?? [];
    list.push(e);
    groups.set(e.set, list);
  }
  const out: { set: string; rows: HistoryRow[] }[] = [];
  for (const [set, list] of groups) {
    const rows: HistoryRow[] = list.map((entry, i) => ({
      index: i + 1,
      entry,
      ...(i > 0 ? { judgement: compareHistoryEntries(list[i - 1]!, entry) } : {}),
    }));
    out.push({ set, rows });
  }
  return out;
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  return `${Math.floor(totalSeconds / 60)}m${String(totalSeconds % 60).padStart(2, "0")}s`;
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** Trend table for `auriga history`. */
export function formatHistory(rows: readonly { set: string; rows: HistoryRow[] }[]): string {
  if (rows.length === 0) return "no eval history entries\n";
  const out: string[] = [];
  for (const group of rows) {
    out.push(`set: ${group.set}`);
    out.push(
      `  ${"#".padStart(2)}  ${"when".padEnd(20)}  ${"auriga".padEnd(7)} ${"commit".padEnd(8)} ${"model".padEnd(18)} ${"runs".padStart(4)}  ${"pass".padStart(7)}  ${"turns".padStart(7)}  ${"tokens".padStart(10)}  ${"elapsed".padStart(8)}  verdict vs previous`,
    );
    for (const row of group.rows) {
      const e = row.entry;
      const model = e.model?.model ?? e.model?.kind ?? "-";
      const verdict = row.judgement
        ? `${row.judgement.verdict}${row.judgement.noise ? ` (noise ±${Number(row.judgement.noise.turns.toFixed(2))} turns, ±${Math.round(row.judgement.noise.elapsedMs)}ms)` : ""}`
        : "(first)";
      out.push(
        `  ${String(row.index).padStart(2)}  ${e.at.slice(0, 19).padEnd(20)}  ${e.auriga.padEnd(7)} ${(e.commit ?? "-").padEnd(8)} ${model.slice(0, 18).padEnd(18)} ${String(e.runs).padStart(4)}  ${pct(e.passRate).padStart(7)}  ${String(e.totalTurns).padStart(7)}  ${
          (e.totalTokens !== undefined ? String(e.totalTokens) : "-").padStart(10)
        }  ${fmtDuration(e.totalElapsedMs).padStart(8)}  ${verdict}`,
      );
      if (row.judgement && row.judgement.reasons.length) {
        for (const reason of row.judgement.reasons) out.push(`      · ${reason}`);
      }
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}