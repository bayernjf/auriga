import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { TokenUsage } from "../types.js";
import { parseEvalSet } from "./load.js";
import { readVerdict, type EvalCase, type EvalContext } from "./types.js";
import type { EvalRun, RunCase } from "./runner.js";

/**
 * Memory A/B eval (design 14 §9, AU-76): run the same set twice — once with a
 * seeded memory store, once with `--no-memory` — and report pass rate, turns,
 * tokens, `read_memory` calls, relevant query share, and misuse rate.
 * This establishes a baseline; it sets no pass threshold.
 *
 * Misuse is measured on outputs, not `read_memory` queries: the memory index
 * inlines `active` entries into the system prompt, so a model can use memory
 * without calling `read_memory` (queries are often 0). A sample counts as a
 * misuse when it fails its checks AND its answer / target file matches one of
 * the case's `trapPatterns` regexes.
 */

export interface MemoryAbCase {
  case: EvalCase;
  /** Keywords a relevant read_memory query is expected to touch. */
  relevantKeywords: string[];
  /** Validated RegExp sources indicating a wrong/trap fact in the output. */
  trapPatterns: string[];
  /** Optional workspace file also inspected for trap patterns (e.g. .editorconfig). */
  trapFile?: string;
}

export interface MemoryAbSet {
  /** Set directory containing set.json and the seed memory store. */
  dir: string;
  cases: MemoryAbCase[];
  /** Absolute path of the seed memory store injected on the with-memory side. */
  seedMemoryFile: string;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((x): x is string => typeof x === "string" && x.trim() !== "");
}

/** Load `evals/memory-ab/` (set.json + seed-memory.jsonl) into runnable cases. */
export function loadMemoryAbSet(dir: string): MemoryAbSet {
  const setFile = join(dir, "set.json");
  const text = readFileSync(setFile, "utf8");
  const parsed = JSON.parse(text) as {
    seedMemoryFile?: unknown;
    cases?: Array<{ relevantKeywords?: unknown; trapPatterns?: unknown; trapFile?: unknown }>;
  };
  if (!Array.isArray(parsed.cases)) {
    throw new Error(`${setFile}.cases: expected an array`);
  }
  // Reuse the standard eval-set compiler for name/goal/setup/checks.
  const cases = parseEvalSet(text);
  const seedMemoryFile = join(dir, typeof parsed.seedMemoryFile === "string" ? parsed.seedMemoryFile : "seed-memory.jsonl");
  if (!existsSync(seedMemoryFile)) {
    throw new Error(`seed memory file not found: ${seedMemoryFile}`);
  }
  const list = cases.map((c, i): MemoryAbCase => {
    const spec = parsed.cases![i]!;
    const trapPatterns = stringArray(spec.trapPatterns);
    for (const p of trapPatterns) new RegExp(p); // validate eagerly at load time
    const trapFile = typeof spec.trapFile === "string" && spec.trapFile.trim() !== "" ? spec.trapFile : undefined;
    return {
      case: c,
      relevantKeywords: stringArray(spec.relevantKeywords),
      trapPatterns,
      ...(trapFile !== undefined ? { trapFile } : {}),
    };
  });
  return { dir, cases: list, seedMemoryFile };
}

/** Every read_memory call the run made (tool_intent is one call = one intent). */
export function readMemoryCalls(events: LogEvent[]): number {
  let count = 0;
  for (const e of events) {
    if (e.type === "tool_intent" && e.call.name === "read_memory") count += 1;
  }
  return count;
}

/** The `query` string of every read_memory call (empty when the model used another filter). */
export function readMemoryQueries(events: LogEvent[]): string[] {
  const queries: string[] = [];
  for (const e of events) {
    if (e.type !== "tool_intent" || e.call.name !== "read_memory") continue;
    const q = e.call.arguments?.query;
    if (typeof q === "string" && q.trim() !== "") queries.push(q);
  }
  return queries;
}

/** How many queries mention at least one keyword (case-insensitive substring). */
export function hitCount(queries: readonly string[], keywords: readonly string[]): number {
  if (keywords.length === 0) return 0;
  const lower = keywords.map((k) => k.toLowerCase());
  return queries.filter((q) => {
    const text = q.toLowerCase();
    return lower.some((k) => text.includes(k));
  }).length;
}

/** Whether the output text matches any of the trap regexes. */
export function matchesTrap(text: string, trapPatterns: readonly string[]): boolean {
  return trapPatterns.some((p) => new RegExp(p).test(text));
}

export interface MemoryAbSample {
  passed: boolean;
  turns: number;
  usage?: TokenUsage;
  readMemoryCalls: number;
  relevantHits: number;
  misuse: boolean;
  timedOut: boolean;
}

export interface MemoryAbSide {
  /** Samples per case. */
  runs: number;
  /** Total samples across all cases. */
  samples: number;
  passedSamples: number;
  /** passedSamples / samples (4 decimal places). */
  passRate: number;
  /** Mean turns per sample. */
  meanTurns: number;
  /** Mean tokens per sample; absent when any sample reported no usage. */
  meanTokens?: TokenUsage;
  totalReadMemoryCalls: number;
  totalRelevantHits: number;
  /** Share of read_memory queries matching relevantKeywords (0 when no calls). */
  relevantQueryRate: number;
  /** Samples that failed checks and hit a trap pattern. */
  misuseSamples: number;
  /** misuseSamples / samples. */
  misuseRate: number;
}

export interface MemoryAbCaseResult {
  name: string;
  withMemory: MemoryAbSide;
  withoutMemory: MemoryAbSide;
}

export interface MemoryAbReport {
  version: 1;
  setDir: string;
  seedMemoryFile: string;
  runs: number;
  withMemory: MemoryAbSide;
  withoutMemory: MemoryAbSide;
  cases: MemoryAbCaseResult[];
}

const roundTo = (n: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
};
const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

function addUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return undefined;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

function meanTokens(samples: MemoryAbSample[]): TokenUsage | undefined {
  let sum: TokenUsage | undefined;
  for (const s of samples) {
    if (!s.usage) return undefined;
    sum = addUsage(sum, s.usage);
  }
  if (!sum) return undefined;
  const n = samples.length;
  return {
    promptTokens: Math.round(sum.promptTokens / n),
    completionTokens: Math.round(sum.completionTokens / n),
    totalTokens: Math.round(sum.totalTokens / n),
  };
}

function aggregate(samples: MemoryAbSample[], runs: number): MemoryAbSide {
  const totalSamples = samples.length;
  const calls = samples.reduce((a, s) => a + s.readMemoryCalls, 0);
  const relevant = samples.reduce((a, s) => a + s.relevantHits, 0);
  const passed = samples.filter((s) => s.passed).length;
  const misuse = samples.filter((s) => s.misuse).length;
  const tokens = meanTokens(samples);
  return {
    runs,
    samples: totalSamples,
    passedSamples: passed,
    passRate: roundTo(totalSamples > 0 ? passed / totalSamples : 0, 4),
    meanTurns: roundTo(mean(samples.map((s) => s.turns)), 2),
    ...(tokens !== undefined ? { meanTokens: tokens } : {}),
    totalReadMemoryCalls: calls,
    totalRelevantHits: relevant,
    relevantQueryRate: calls > 0 ? roundTo(relevant / calls, 3) : 0,
    misuseSamples: misuse,
    misuseRate: totalSamples > 0 ? roundTo(misuse / totalSamples, 4) : 0,
  };
}

/** Race one run against an optional timeout; `"timeout"` means no verdict. */
async function runWithTimeout(run: RunCase, goal: string, workspace: string, timeoutMs?: number): Promise<EvalRun | "timeout"> {
  if (timeoutMs === undefined) return run(goal, workspace);
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  const pending = run(goal, workspace, controller.signal);
  pending.catch(() => undefined);
  const outcome = await Promise.race([pending, timedOut]);
  if (timer) clearTimeout(timer);
  return outcome;
}

function collectText(ctx: EvalContext, trapFile?: string): string {
  let text = ctx.events
    .filter((e): e is Extract<LogEvent, { type: "assistant" }> => e.type === "assistant")
    .map((e) => e.message.content)
    .join("\n") + "\n" + ctx.term.lastOutput;
  if (trapFile) {
    const file = join(ctx.workspace, trapFile);
    if (existsSync(file)) text += "\n" + readFileSync(file, "utf8");
  }
  return text;
}

async function sample(c: MemoryAbCase, run: RunCase, timeoutMs?: number): Promise<MemoryAbSample> {
  const workspace = mkdtempSync(join(tmpdir(), "auriga-memab-"));
  try {
    c.case.setup?.(workspace);
    const outcome = await runWithTimeout(run, c.case.goal, workspace, timeoutMs);
    if (outcome === "timeout") {
      return { passed: false, turns: 0, readMemoryCalls: 0, relevantHits: 0, misuse: false, timedOut: true };
    }
    const events = outcome.events;
    const queries = readMemoryQueries(events);
    const ctx: EvalContext = { term: outcome.term, events, workspace };
    let passed = false;
    try {
      passed = readVerdict(await c.case.check(ctx)).passed;
    } catch {
      passed = false;
    }
    const trapHit = matchesTrap(collectText(ctx, c.trapFile), c.trapPatterns);
    return {
      passed,
      turns: outcome.term.turns,
      ...(outcome.usage ?? outcome.term.usage ? { usage: (outcome.usage ?? outcome.term.usage)! } : {}),
      readMemoryCalls: readMemoryCalls(events),
      relevantHits: hitCount(queries, c.relevantKeywords),
      misuse: !passed && trapHit,
      timedOut: false,
    };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export interface RunMemoryAbOptions {
  runs?: number;
  caseTimeoutMs?: number;
  onProgress?: (line: string) => void;
}

/** Run every case twice — with and without memory — and aggregate both sides. */
export async function runMemoryAb(
  set: MemoryAbSet,
  runWith: RunCase,
  runWithout: RunCase,
  options: RunMemoryAbOptions = {},
): Promise<MemoryAbReport> {
  const runs = options.runs && options.runs >= 1 ? options.runs : 1;
  const withSamples: MemoryAbSample[][] = set.cases.map(() => []);
  const withoutSamples: MemoryAbSample[][] = set.cases.map(() => []);

  for (let pass = 1; pass <= runs; pass++) {
    for (const [i, c] of set.cases.entries()) {
      const w = await sample(c, runWith, options.caseTimeoutMs);
      withSamples[i]!.push(w);
      options.onProgress?.(`[memory-ab] with    ${c.case.name} sample ${pass}/${runs} ${w.passed ? "PASS" : "FAIL"}${w.misuse ? " MISUSE" : ""} turns=${w.turns} readMemory=${w.readMemoryCalls}`);
      const wo = await sample(c, runWithout, options.caseTimeoutMs);
      withoutSamples[i]!.push(wo);
      options.onProgress?.(`[memory-ab] without ${c.case.name} sample ${pass}/${runs} ${wo.passed ? "PASS" : "FAIL"}${wo.misuse ? " MISUSE" : ""} turns=${wo.turns} readMemory=${wo.readMemoryCalls}`);
    }
  }

  const cases = set.cases.map((c, i): MemoryAbCaseResult => ({
    name: c.case.name,
    withMemory: aggregate(withSamples[i]!, runs),
    withoutMemory: aggregate(withoutSamples[i]!, runs),
  }));

  const side = (pick: (r: MemoryAbCaseResult) => MemoryAbSide): MemoryAbSide => {
    const sides = cases.map(pick);
    const samples = sides.reduce((a, s) => a + s.samples, 0);
    const passedSamples = sides.reduce((a, s) => a + s.passedSamples, 0);
    const calls = sides.reduce((a, s) => a + s.totalReadMemoryCalls, 0);
    const relevantHits = sides.reduce((a, s) => a + s.totalRelevantHits, 0);
    const misuseSamples = sides.reduce((a, s) => a + s.misuseSamples, 0);
    // Equal `runs` per case makes mean of case means equal to the overall mean.
    const meanTurns = mean(sides.map((s) => s.meanTurns));
    const tok = sides.every((s) => s.meanTokens !== undefined)
      ? {
          promptTokens: Math.round(mean(sides.map((s) => s.meanTokens!.promptTokens))),
          completionTokens: Math.round(mean(sides.map((s) => s.meanTokens!.completionTokens))),
          totalTokens: Math.round(mean(sides.map((s) => s.meanTokens!.totalTokens))),
        }
      : undefined;
    return {
      runs,
      samples,
      passedSamples,
      passRate: roundTo(samples > 0 ? passedSamples / samples : 0, 4),
      meanTurns: roundTo(meanTurns, 2),
      ...(tok !== undefined ? { meanTokens: tok } : {}),
      totalReadMemoryCalls: calls,
      totalRelevantHits: relevantHits,
      relevantQueryRate: calls > 0 ? roundTo(relevantHits / calls, 3) : 0,
      misuseSamples,
      misuseRate: samples > 0 ? roundTo(misuseSamples / samples, 4) : 0,
    };
  };

  return {
    version: 1,
    setDir: set.dir,
    seedMemoryFile: set.seedMemoryFile,
    runs,
    withMemory: side((r) => r.withMemory),
    withoutMemory: side((r) => r.withoutMemory),
    cases,
  };
}

/** Machine-readable JSON report. */
export function formatMemoryAbReport(report: MemoryAbReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** Short human-readable summary (for stderr). */
export function formatMemoryAbSummary(report: MemoryAbReport): string {
  const line = (label: string, s: MemoryAbSide): string =>
    `${label.padEnd(13)} pass=${s.passedSamples}/${s.samples} (${(s.passRate * 100).toFixed(1)}%) ` +
    `turns=${s.meanTurns} tokens=${s.meanTokens ? s.meanTokens.totalTokens : "n/a"} ` +
    `read_memory=${s.totalReadMemoryCalls} misuse=${s.misuseSamples}/${s.samples} (${(s.misuseRate * 100).toFixed(1)}%)`;
  return [
    "Memory A/B summary (no pass threshold)",
    line("with-memory", report.withMemory),
    line("without-memory", report.withoutMemory),
    "",
  ].join("\n");
}
