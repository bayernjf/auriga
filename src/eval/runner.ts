import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogEvent } from "../log/events.js";
import type { Termination, TerminationReason, TokenUsage } from "../types.js";
import { addUsage } from "../model/usage.js";
import { isDailyQuotaExhaustedMessage } from "../model/resilience.js";
import { BudgetTracker, type ImprovementBudget } from "../improvement/budget.js";
import { readVerdict, type TrustedEvalDeps } from "./types.js";
import { materializeWorkspaceDirs } from "./workspace.js";
import type { EvalCase } from "./eval-set.js";

/** One executed case: the run outcome, its log, and its wall-clock cost. */
export interface EvalRun {
  term: Termination;
  events: LogEvent[];
  elapsedMs: number;
  /** Token usage for the run, when the provider reported it. */
  usage?: TokenUsage;
}

/**
 * A run bound to one case's goal and its isolated workspace. The optional
 * signal is aborted when the case exceeds `caseTimeoutMs`, so a run that
 * implements it (the CLI eval command kills its child process) stops early.
 */
export interface RunCaseOptions {
  /** Effective turn cap when the case overrides the suite default. */
  maxTurns?: number;
}

export type RunCase = (
  goal: string,
  workspace: string,
  signal?: AbortSignal,
  options?: RunCaseOptions,
) => Promise<EvalRun>;

/** One execution of a case: what that single sample recorded and cost. */
export type EvalSample = Omit<EvalResult, "caseName" | "passRate" | "samples">;

export interface EvalResult {
  caseName: string;
  /** True only when every sample passed; with one sample that is the sample's own verdict. */
  passed: boolean;
  /** Mean over the samples. */
  turns: number;
  elapsedMs: number;
  /** Attempts spent across all samples of the case. */
  attempts: number;
  /** True when the case hit `caseTimeoutMs` and never produced a verdict. */
  timedOut: boolean;
  /** Mean token usage, when every sample reported it; one silent sample makes the mean unknown. */
  usage?: TokenUsage;
  /** Failure classification when the check failed, else the run's termination reason. */
  reason?: string;
  /** How the recorded run ended; separate from a check's own failure reason. */
  terminationReason?: TerminationReason;
  /** True when the run ended on a model/transport/runner error rather than a task outcome. */
  infraError?: boolean;
  /** Diagnostic details from a failed check (e.g. hidden-test stderr/stdout tail). */
  detail?: string;
  /** Tail of the run's final output; the first thing worth reading on a FAIL. */
  lastOutput?: string;
  /** Per-case turn cap override, when the case declares one. */
  maxTurns?: number;
  /** Share of samples that passed; present only when the case was sampled more than once. */
  passRate?: number;
  /** The samples behind the aggregates above; present only when the case was sampled more than once. */
  samples?: EvalSample[];
}

export interface EvalSummary {
  passRate: number;
  totalTurns: number;
  totalElapsedMs: number;
  /** Mean tokens per run across the cases that reported usage; absent when none did. */
  totalUsage?: TokenUsage;
  /** Number of samples that ended on an infrastructure error; absent when none did. */
  infraErrors?: number;
  results: EvalResult[];
}

export interface RepoWorkspace {
  /** Local git repo path to checkout each case's workspace from. */
  path: string;
  /** Branch/commit to checkout (defaults to HEAD). */
  ref?: string;
  /** Directories to symlink from the repo into the worktree (e.g. node_modules). */
  linkDirs?: string[];
}

export interface EvalSuiteOptions {
  budget?: ImprovementBudget;
  /** Default cap for a case that does not declare its own timeout. */
  caseTimeoutMs?: number;
  /** Explicit CLI override that takes precedence over a case's own timeout. */
  caseTimeoutOverrideMs?: number;
  /** Extra attempts for a case whose run ended in a retryable error (default 0). */
  retries?: number;
  /** Decides whether a failed run is worth retrying; defaults to network errors. */
  retryable?: (term: Termination) => boolean;
  /**
   * How many times each case is run (default 1). A sample gets its own
   * workspace, timeout and retries; more than one measures run-to-run noise.
   * The set is sampled pass by pass, every case once per pass.
   */
  runs?: number;
  /** Called once per case with the recorded result (CLI progress lines). */
  onResult?: (result: EvalResult) => void;
  /** Called as each sample of a sampled case lands, so a long run still shows progress. */
  onSample?: (sample: EvalSample & { caseName: string; run: number; runs: number }) => void;
  /** Create the isolated workspace for one case (defaults to a temp directory). */
  makeWorkspace?: (caseName: string) => string;
  /** Remove a case workspace afterwards (defaults to recursive removal). */
  cleanupWorkspace?: (dir: string) => void;
  /** Snapshot each case's workspace from a real git repo (real-codebase eval). */
  repo?: RepoWorkspace;
}

const defaultMakeWorkspace = (caseName: string): string =>
  mkdtempSync(join(tmpdir(), `auriga-eval-${caseName.replace(/[^a-z0-9-]/gi, "-")}-`));

const defaultCleanupWorkspace = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
};

const ARCHIVE_MAX_BUFFER = 256 * 1024 * 1024;

/** Ruler/spec paths excluded so the agent cannot read test locations or golden refs. */
const SNAPSHOT_EXCLUDED_PATHS = ["evals"];

/**
 * Extract a git ref's tracked tree and initialise a fresh one-commit repo.
 * Unlike `git worktree add`, this snapshot shares no `.git` objects, refs,
 * remotes or worktree metadata with the host repository, so an agent cannot
 * read later commits (or hidden tests from them) through `git log/show`.
 * The `evals/` tree is excluded from the archive itself, hiding case specs
 * (test file paths, golden commits, allow lists) from the agent workspace.
 */
function exportRepoSnapshot(repoPath: string, dir: string, ref: string): void {
  const excludes = SNAPSHOT_EXCLUDED_PATHS.map((path) => `:!${path}`);
  const archive = spawnSync("git", ["-C", repoPath, "archive", "--format=tar", ref, "--", ".", ...excludes], {
    maxBuffer: ARCHIVE_MAX_BUFFER,
  });
  if (archive.error) throw archive.error;
  if (archive.status !== 0) {
    throw new Error(`git archive ${ref} failed: ${archive.stderr?.toString("utf8").trim() ?? ""}`);
  }
  const extract = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout, maxBuffer: ARCHIVE_MAX_BUFFER });
  if (extract.error) throw extract.error;
  if (extract.status !== 0) {
    throw new Error(`tar extract failed: ${extract.stderr?.toString("utf8").trim() ?? ""}`);
  }
}

/** Snapshot a local git repo at the case ref into an isolated directory. */
function makeGitWorkspace(repo: RepoWorkspace, caseName: string, ref?: string): string {
  const dir = mkdtempSync(join(tmpdir(), `auriga-eval-${caseName.replace(/[^a-z0-9-]/gi, "-")}-`));
  const linkDirs = repo.linkDirs ?? ["node_modules"];
  try {
    exportRepoSnapshot(repo.path, dir, ref ?? repo.ref ?? "HEAD");
    execFileSync("git", ["-C", dir, "init", "-q"], { stdio: "ignore" });
    writeFileSync(join(dir, ".git", "info", "exclude"), `${linkDirs.join("\n")}\n`, "utf8");
    execFileSync("git", ["-C", dir, "add", "-A"], { stdio: "ignore" });
    execFileSync(
      "git",
      [
        "-C",
        dir,
        "-c",
        "user.name=auriga-eval",
        "-c",
        "user.email=eval@auriga.local",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "eval workspace snapshot",
      ],
      { stdio: "ignore" },
    );
    materializeWorkspaceDirs(repo.path, dir, linkDirs);
    return dir;
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

const RETRYABLE_ERROR =
  /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network error|model request failed: (429|5\d\d)/i;

/**
 * Default retry policy: only infrastructure-looking failures. A run that ended
 * for a real reason (tool denied, max turns, a failing check) is never retried —
 * that would just buy the same answer twice.
 */
export function isRetryableError(term: Termination): boolean {
  if (term.reason !== "error") return false;
  if (isDailyQuotaExhaustedMessage(term.lastOutput)) return false;
  return RETRYABLE_ERROR.test(term.lastOutput);
}

const INFRA_ERROR_TEXT =
  /model request failed: \d{3}\b|model (?:first response|stream idle|request) timed out|model stream interrupted|all models failed|ModelTimeoutError|ModelFallbackError|StreamInterruptedError|^no termination event in |^log unreadable \(/i;

/**
 * True when an eval run ended on a model/transport/runner failure rather than
 * a task outcome: HTTP errors, timeouts, interrupted streams, exhausted quota,
 * or a child that died without a readable termination event. A model calling
 * an unknown tool or a hook blocking a prompt stays a task failure.
 */
export function isInfrastructureError(term: Termination): boolean {
  if (term.reason !== "error") return false;
  if (isRetryableError(term) || isDailyQuotaExhaustedMessage(term.lastOutput)) return true;
  return INFRA_ERROR_TEXT.test(term.lastOutput);
}

/** Race one run against the case timeout; `timedOut` means no run result. */
async function runWithTimeout(
  goal: string,
  workspace: string,
  run: RunCase,
  timeoutMs: number | undefined,
  runOptions: RunCaseOptions | undefined,
): Promise<{ run?: EvalRun; timedOut: boolean }> {
  if (timeoutMs === undefined) return { run: await run(goal, workspace, undefined, runOptions), timedOut: false };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });
  const pending = run(goal, workspace, controller.signal, runOptions);
  // A late rejection after the timeout already won must not crash the suite.
  pending.catch(() => undefined);
  try {
    const outcome = await Promise.race([pending, timeout]);
    // Decide on the timer, not on who won the race: a run that resolves
    // because it saw the abort is still a timeout, and its partial state must
    // not be graded.
    if (timedOut || outcome === "timeout") return { timedOut: true };
    return { run: outcome, timedOut: false };
  } catch (err) {
    // Same for a run that rejects on the abort: the timer already decided, so
    // the suite records a timeout instead of an infrastructure error.
    if (timedOut) return { timedOut: true };
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Everything one sample of a case needs; resolved once per suite. */
interface CaseRunner {
  run: RunCase;
  tracker: BudgetTracker | undefined;
  make: (c: EvalCase) => string;
  cleanup: (dir: string) => void;
  caseTimeoutMs: number | undefined;
  caseTimeoutOverrideMs: number | undefined;
  retries: number;
  retryable: (term: Termination) => boolean;
  trustedDeps?: TrustedEvalDeps;
}

/** One sample of a case: attempt it until a verdict is recorded. */
async function sampleCase(c: EvalCase, r: CaseRunner): Promise<EvalSample> {
  let attempts = 0;
  for (;;) {
    attempts += 1;
    // A retry gets a fresh workspace: the previous attempt may have left
    // half-written files behind, and a retry must not inherit them.
    const workspace = r.make(c);
    const timeoutMs = r.caseTimeoutOverrideMs ?? c.timeoutMs ?? r.caseTimeoutMs;
    const runOptions = c.maxTurns !== undefined ? { maxTurns: c.maxTurns } : undefined;
    try {
      c.setup?.(workspace);
      const outcome = await runWithTimeout(c.goal, workspace, r.run, timeoutMs, runOptions);
      if (outcome.timedOut || !outcome.run) {
        // A timeout still spent its wall clock; charging it keeps a set of
        // timing-out cases from being free against the budget.
        r.tracker?.consume(0, timeoutMs ?? 0);
        return {
          passed: false,
          turns: 0,
          elapsedMs: timeoutMs ?? 0,
          attempts,
          timedOut: true,
          reason: "timeout",
          ...(c.maxTurns !== undefined ? { maxTurns: c.maxTurns } : {}),
        };
      }
      const run = outcome.run;
      const usage = run.usage ?? run.term.usage;
      // Charged before grading: a run that fails its check still cost the budget.
      r.tracker?.consume(run.term.turns, run.elapsedMs, usage?.totalTokens);
      const verdict = readVerdict(
        await c.check({
          term: run.term,
          events: run.events,
          workspace,
          ...(r.trustedDeps !== undefined ? { trustedDeps: r.trustedDeps } : {}),
        }),
      );
      // A case that names its own failure classifies better than the run's
      // termination reason, which is "completed" whenever the agent just stopped.
      // An infrastructure error is recorded separately so `passed: true` with a
      // model 500 during wrap-up cannot look like a clean run.
      const sample: EvalSample = {
        passed: verdict.passed,
        turns: run.term.turns,
        elapsedMs: run.elapsedMs,
        attempts,
        timedOut: false,
        reason: !verdict.passed && verdict.reason !== undefined ? verdict.reason : run.term.reason,
        terminationReason: run.term.reason,
        ...(isInfrastructureError(run.term) ? { infraError: true } : {}),
        ...(c.maxTurns !== undefined ? { maxTurns: c.maxTurns } : {}),
        ...(verdict.detail !== undefined ? { detail: verdict.detail } : {}),
        lastOutput: run.term.lastOutput.slice(-500),
        ...(usage !== undefined ? { usage } : {}),
      };
      // A real failure is never retried: that would just buy the same answer twice.
      if (!r.retryable(run.term) || attempts > r.retries) return sample;
    } finally {
      r.cleanup(workspace);
    }
  }
}

/** `runs` is a number of samples; anything but a positive integer is a caller bug, not a request to run once. */
function resolveRuns(runs: number | undefined): number {
  if (runs === undefined) return 1;
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`runs must be a positive integer, got ${runs}`);
  return runs;
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

/** One decimal is as precise as a mean of small counts needs to be. */
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Mean token usage, rounded; honest only when every sample reported, else unknown. */
function meanUsage(samples: readonly EvalSample[]): TokenUsage | undefined {
  let sum: TokenUsage | undefined;
  for (const s of samples) {
    if (!s.usage) return undefined;
    sum = sum ? addUsage(sum, s.usage) : s.usage;
  }
  if (!sum) return undefined;
  const n = samples.length;
  return {
    promptTokens: Math.round(sum.promptTokens / n),
    completionTokens: Math.round(sum.completionTokens / n),
    totalTokens: Math.round(sum.totalTokens / n),
  };
}

/**
 * Fold the samples of one case into the result that reports and verdicts
 * read: means for cost, and "passed" only when nothing failed. The first
 * failed sample explains a failure; the samples stay on the result for anyone
 * who wants the spread.
 */
export function aggregateSamples(caseName: string, samples: EvalSample[]): EvalResult {
  const failed = samples.find((s) => !s.passed);
  const infra = samples.find((s) => s.infraError);
  const explain = failed ?? infra ?? samples[samples.length - 1];
  const usage = meanUsage(samples);
  return {
    caseName,
    passed: samples.length > 0 && failed === undefined,
    passRate: samples.length === 0 ? 0 : samples.filter((s) => s.passed).length / samples.length,
    turns: samples.length === 0 ? 0 : round1(mean(samples.map((s) => s.turns))),
    elapsedMs: samples.length === 0 ? 0 : Math.round(mean(samples.map((s) => s.elapsedMs))),
    attempts: samples.reduce((a, s) => a + s.attempts, 0),
    timedOut: samples.some((s) => s.timedOut),
    ...(usage !== undefined ? { usage } : {}),
    ...(explain?.reason !== undefined ? { reason: explain.reason } : {}),
    ...(explain?.terminationReason !== undefined ? { terminationReason: explain.terminationReason } : {}),
    ...(samples.some((s) => s.infraError) ? { infraError: true } : {}),
    ...(explain?.maxTurns !== undefined ? { maxTurns: explain.maxTurns } : {}),
    ...(explain?.detail !== undefined ? { detail: explain.detail } : {}),
    ...(explain?.lastOutput !== undefined ? { lastOutput: explain.lastOutput } : {}),
    samples,
  };
}

/** What each pass over the set cost: the i-th sample of every case, summed. */
export interface PassTotals {
  runs: number;
  turns: number[];
  elapsedMs: number[];
  tokens?: number[];
}

/**
 * The total of each pass over the set. Samples are taken pass by pass, so
 * the i-th sample of every case belongs to the same pass and the i-th totals
 * are what that pass cost as a whole. Undefined unless every case has at
 * least two samples: one unsampled case would leave the passes incomplete.
 * Tokens are absent when any sample did not report usage.
 */
export function passTotals(summary: EvalSummary): PassTotals | undefined {
  if (summary.results.length === 0) return undefined;
  const runs = Math.min(...summary.results.map((r) => r.samples?.length ?? 0));
  if (runs < 2) return undefined;

  // Totals of the i-th pass; undefined when a sample has no value for the metric.
  const totals = (pick: (s: EvalSample) => number | undefined): number[] | undefined => {
    const perRun: number[] = [];
    for (let i = 0; i < runs; i++) {
      let total = 0;
      for (const r of summary.results) {
        const value = pick(r.samples![i]!);
        if (value === undefined) return undefined;
        total += value;
      }
      perRun.push(total);
    }
    return perRun;
  };

  const tokens = totals((s) => s.usage?.totalTokens);
  return {
    runs,
    turns: totals((s) => s.turns)!,
    elapsedMs: totals((s) => s.elapsedMs)!,
    ...(tokens !== undefined ? { tokens } : {}),
  };
}

/** How far the set's totals moved between identical runs. */
export interface EvalSpread {
  /** Samples per case. */
  runs: number;
  /** Range (max minus min) of the passes' total turns. */
  turns: number;
  /** Range of the passes' total elapsed time, in ms. */
  elapsedMs: number;
  /** Range of total tokens; absent unless every sample reported usage. */
  tokens?: number;
}

/** The observed swing between identical runs: the range of the passes' totals. */
export function estimateSpread(summary: EvalSummary): EvalSpread | undefined {
  const v = passTotals(summary);
  if (!v) return undefined;
  const range = (xs: number[]): number => Math.max(...xs) - Math.min(...xs);
  return {
    runs: v.runs,
    turns: round1(range(v.turns)),
    elapsedMs: Math.round(range(v.elapsedMs)),
    ...(v.tokens !== undefined ? { tokens: Math.round(range(v.tokens)) } : {}),
  };
}

/** A difference of means this small or smaller is not evidence of a change. */
export interface EvalNoiseBand {
  /** Samples per case behind each side; 1 means that side's own noise went unmeasured. */
  runs: { baseline: number; candidate: number };
  turns: number;
  elapsedMs: number;
  /** Absent unless every sample on both sides reported usage. */
  tokens?: number;
}

/** Two-sided 95% critical values of t, indexed by degrees of freedom 1..30. */
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101,
  2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

function criticalT(degreesOfFreedom: number): number {
  if (degreesOfFreedom <= T95.length) return T95[degreesOfFreedom - 1]!;
  // Beyond the table, t approaches the normal value from above.
  return 1.96 + 2.4 / degreesOfFreedom;
}

/** Sample standard deviation (n − 1 in the denominator). */
function deviation(xs: number[]): number {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/**
 * The band a difference of means has to clear to count as a change: the
 * critical value of a two-sided 95% t-test times the standard error of that
 * difference, each side contributing its own spread and sample count.
 *
 * Three samples per side give a wide band, so little is concluded from little;
 * the band narrows as samples add up, so a real change becomes visible once
 * enough of them are in; and one slow outlier only inflates the variance,
 * instead of setting the bar for good the way a range would.
 *
 * A side with one sample still moves like the other side does, so it gets that
 * side's spread behind a sample count of one. That keeps a sampled baseline
 * compared against a single-shot candidate from falling back to the bare
 * tolerance, which would read one lucky run as a change.
 */
export function noiseBand(baseline: EvalSummary, candidate: EvalSummary): EvalNoiseBand | undefined {
  const sampled = { baseline: passTotals(baseline), candidate: passTotals(candidate) };
  if (!sampled.baseline && !sampled.candidate) return undefined;

  // Each side's samples per case when it was sampled, else a single draw.
  const runs = { baseline: sampled.baseline?.runs ?? 1, candidate: sampled.candidate?.runs ?? 1 };
  const band = (metric: "turns" | "elapsedMs" | "tokens"): number | undefined => {
    // A side's own spread when it was sampled; the other side's when it was not.
    // A sampled side without the metric has no spread to borrow.
    const spread = (side: PassTotals | undefined, other: PassTotals | undefined): number | undefined => {
      const values = side?.[metric] ?? (side === undefined ? other?.[metric] : undefined);
      return values === undefined ? undefined : deviation(values);
    };
    const b = spread(sampled.baseline, sampled.candidate);
    const c = spread(sampled.candidate, sampled.baseline);
    if (b === undefined || c === undefined) return undefined;
    return criticalT(runs.baseline + runs.candidate - 2) * Math.sqrt(b ** 2 / runs.baseline + c ** 2 / runs.candidate);
  };

  // Tokens are only ever judged when both sides reported them at all.
  const tokens = baseline.totalUsage && candidate.totalUsage ? band("tokens") : undefined;
  return {
    runs,
    turns: round1(band("turns")!),
    elapsedMs: Math.round(band("elapsedMs")!),
    ...(tokens !== undefined ? { tokens: Math.round(tokens) } : {}),
  };
}

/**
 * Run every case in its own workspace and aggregate pass rate + turn/time/token
 * cost (rsi.md §5). Each `check` sees that workspace, so a case asserts real
 * side effects instead of trusting the model's self-report.
 *
 * With `runs` above one, every case is sampled that many times and its result
 * carries the means plus the samples themselves; a single sample keeps the
 * result shape it always had.
 */
export async function runEvalSet(
  cases: EvalCase[],
  run: RunCase,
  options: EvalSuiteOptions = {},
): Promise<EvalSummary> {
  const tracker = options.budget ? new BudgetTracker(options.budget) : undefined;
  const make: (c: EvalCase) => string = options.makeWorkspace
    ? (c) => options.makeWorkspace!(c.name)
    : options.repo
      ? (c) => makeGitWorkspace(options.repo!, c.name, c.repoRef)
      : (c) => defaultMakeWorkspace(c.name);
  const cleanup = options.cleanupWorkspace ?? defaultCleanupWorkspace;
  const runs = resolveRuns(options.runs);
  const runner: CaseRunner = {
    run,
    tracker,
    make,
    cleanup,
    caseTimeoutMs: options.caseTimeoutMs,
    caseTimeoutOverrideMs: options.caseTimeoutOverrideMs,
    retries: options.retries ?? 0,
    retryable: options.retryable ?? isRetryableError,
    ...(options.repo !== undefined
      ? {
          trustedDeps: {
            repoPath: options.repo.path,
            dirs: options.repo.linkDirs ?? ["node_modules"],
          },
        }
      : {}),
  };
  const results: EvalResult[] = [];
  const samplesOf: EvalSample[][] = cases.map(() => []);
  const report = (c: EvalCase, samples: EvalSample[]): void => {
    // One sample keeps the exact result shape as before.
    const recorded = runs === 1 ? { caseName: c.name, ...samples[0]! } : aggregateSamples(c.name, samples);
    results.push(recorded);
    options.onResult?.(recorded);
  };

  // A pass runs every case once. Samples are taken pass by pass rather than
  // case by case, so the i-th sample of every case comes from the same pass:
  // those samples add up to what one real run of the set cost, with whatever
  // the machine and the gateway were doing at the time.
  for (let pass = 1; pass <= runs; pass++) {
    for (const [index, c] of cases.entries()) {
      const sample = await sampleCase(c, runner);
      samplesOf[index]!.push(sample);
      // One run per case reports each case as it finishes, as it always has.
      if (runs === 1) report(c, samplesOf[index]!);
      else options.onSample?.({ ...sample, caseName: c.name, run: pass, runs });
    }
  }
  if (runs > 1) for (const [index, c] of cases.entries()) report(c, samplesOf[index]!);

  // A case's share of passes is its own pass rate (all of it with one sample);
  // the set's is the average over its cases, so a 4-of-5 case counts as 0.8.
  const passRate =
    cases.length === 0 ? 0 : results.reduce((a, r) => a + (r.passRate ?? (r.passed ? 1 : 0)), 0) / cases.length;
  const withUsage = results.flatMap((r) => (r.usage ? [r.usage] : []));
  const totalUsage = withUsage.length > 0 ? withUsage.reduce(addUsage) : undefined;
  const infraErrors = results.reduce(
    (count, r) => count + (r.samples ? r.samples.filter((s) => s.infraError).length : r.infraError ? 1 : 0),
    0,
  );
  return {
    passRate,
    totalTurns: round1(results.reduce((a, r) => a + r.turns, 0)),
    totalElapsedMs: Math.round(results.reduce((a, r) => a + r.elapsedMs, 0)),
    ...(totalUsage !== undefined ? { totalUsage } : {}),
    ...(infraErrors > 0 ? { infraErrors } : {}),
    results,
  };
}

export interface EvalDiff {
  baseline: EvalSummary;
  candidate: EvalSummary;
  passRateDelta: number;
  turnsDelta: number;
  elapsedMsDelta: number;
  /** Token delta; absent unless both sides reported usage. */
  tokensDelta?: number;
}

/** A/B comparison; positive deltas favour the candidate on pass rate. */
export function compareEval(baseline: EvalSummary, candidate: EvalSummary): EvalDiff {
  const baseTokens = baseline.totalUsage?.totalTokens;
  const candTokens = candidate.totalUsage?.totalTokens;
  return {
    baseline,
    candidate,
    passRateDelta: candidate.passRate - baseline.passRate,
    // Means carry one decimal; subtracting them must not grow float tails.
    turnsDelta: round1(candidate.totalTurns - baseline.totalTurns),
    elapsedMsDelta: candidate.totalElapsedMs - baseline.totalElapsedMs,
    ...(baseTokens !== undefined && candTokens !== undefined ? { tokensDelta: candTokens - baseTokens } : {}),
  };
}
