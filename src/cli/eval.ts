import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { FileEventLog } from "../log/file-event-log.js";
import { loadEvalSet } from "../eval/load.js";
import { loadRealEvalSet } from "../eval/real.js";
import {
  compareEval,
  estimateSpread,
  runEvalSet,
  type EvalResult,
  type EvalRun,
  type EvalSample,
  type EvalSummary,
  type RunCase,
} from "../eval/runner.js";
import { addUsage } from "../model/usage.js";
import { formatJudgement, judgeEvalDiff, type CostPolicy, type EvalJudgement } from "../eval/verdict.js";
import type { LogEvent } from "../log/events.js";
import type { Termination, TerminationReason, TokenUsage } from "../types.js";
import { BoundedTextBuffer, terminateProcessTree } from "../tools/process.js";
import type { ModelResolution } from "../model/config.js";
import { resolveBackendKind } from "../execution/index.js";
import { sandboxAvailable, sandboxUnavailableReason } from "../tools/sandbox.js";

/** Safety net for eval cases that do not specify their own timeout. */
export const DEFAULT_EVAL_CASE_TIMEOUT_MS = 600_000;

export function resolveEvalCaseTimeout(value: number | undefined): number {
  return value ?? DEFAULT_EVAL_CASE_TIMEOUT_MS;
}

/**
 * Evals run model-issued shell commands in disposable workspaces, so on a
 * platform with a workspace sandbox (sandbox-exec on macOS, bubblewrap on
 * Linux) they default to the workspace sandbox with host read isolation.
 * Explicit `--backend local` / `--sandbox off` stays the opt-out, and
 * platforms without a sandbox keep the legacy local backend — but report why
 * so the silent fallback is observable. `--sandbox strict` demands sandbox +
 * read isolation and fails instead of falling back.
 */
/**
 * Human-readable warning for an implicit eval fallback to the local backend.
 * Explains that LocalBackend is not an OS filesystem sandbox and how to demand
 * strict isolation (--sandbox strict, exit 2) or explicitly opt out
 * (--backend local, which never triggers this fallback warning).
 */
export function evalSandboxFallbackNotice(fallbackReason: string): string {
  return (
    `${fallbackReason} — local backend is NOT an OS filesystem sandbox: ` +
    "shell commands run with host user permissions and unrestricted network " +
    "(only in-process file tools enforce workspace/credential paths). " +
    "Pass --sandbox strict to refuse to run and exit 2 instead of falling back, " +
    "or pass --backend local explicitly to opt out without this fallback warning."
  );
}

export interface EvalBackendChoice {
  backend: "local" | "sandbox";
  sandboxReadIsolation?: boolean;
  /** Why the default silently fell back to local (no wrapper on this host). */
  fallbackReason?: string;
  /** Why `--sandbox strict` refused to run (set when the host lacks a wrapper). */
  strictUnavailable?: string;
  /** Why an explicit `--backend sandbox` / `--sandbox workspace` refused to run. */
  sandboxUnavailable?: string;
}

/** The refusal message for an explicit sandbox request that cannot run on this host. */
export function evalBackendRefusal(choice: EvalBackendChoice): string | undefined {
  return choice.strictUnavailable ?? choice.sandboxUnavailable;
}

export function evalBackendChoice(
  args: { backend?: "local" | "sandbox"; sandbox?: "off" | "workspace" | "strict"; sandboxReadIsolation?: boolean },
  available: boolean = sandboxAvailable(),
  platform: NodeJS.Platform = process.platform,
): EvalBackendChoice {
  if (args.sandbox === "strict") {
    if (!available) {
      return {
        backend: "sandbox",
        sandboxReadIsolation: true,
        strictUnavailable: sandboxUnavailableReason(platform),
      };
    }
    return { backend: "sandbox", sandboxReadIsolation: true };
  }
  const explicit = args.backend !== undefined || args.sandbox !== undefined;
  if (!explicit) {
    if (!available) {
      return { backend: "local", fallbackReason: sandboxUnavailableReason(platform) };
    }
    return { backend: "sandbox", sandboxReadIsolation: true };
  }
  const backend = resolveBackendKind({
    ...(args.backend !== undefined ? { backend: args.backend } : {}),
    ...(args.sandbox !== undefined ? { sandbox: args.sandbox } : {}),
  });
  if (backend === "sandbox") {
    return {
      backend,
      sandboxReadIsolation: true,
      ...(!available ? { sandboxUnavailable: sandboxUnavailableReason(platform) } : {}),
    };
  }
  return { backend };
}

/**
 * `auriga --eval` — run an eval set against a real model and report pass rate
 * plus turn/time/token cost.
 *
 * Each case runs as a child `auriga -p` process in its own workspace. That is
 * what makes a per-case timeout real: the runner aborts the case and this
 * process kills the child, instead of leaving an in-process loop running in the
 * background after the verdict was already recorded.
 */

export interface EvalRunOptions {
  /** Path to the built CLI entry (`dist/cli.js`). */
  cliEntry: string;
  /** Directory for per-case event logs. */
  logDir: string;
  maxTurns: number;
  dangerLevel: number;
  maxOutputTokens?: number;
  /** Forward `--tool-timeout` so child runs share the same executor timeout. */
  toolTimeoutMs?: number;
  compress?: number;
  repoMap?: import("../context/repo-map.js").RepoMapOptions;
  planMode?: boolean;
  /** Forward `--lsp` (and optional `--lsp-config`) for post-edit diagnostics. */
  lsp?: { config?: string };
  modelConfig?: string;
  /** Forward `--fallback-models` so child runs share the same fallback chain. */
  fallbackModels?: string[];
  /** Forward `--context-window` so each child runs the same pre-request budget. */
  contextWindow?: number;
  /** Forward `--no-budget` to keep a configured budget off in child runs. */
  noBudget?: boolean;
  /** Forward `--backend` so child runs use the same execution backend. */
  backend?: "local" | "sandbox";
  /** Forward `--sandbox-network` for sandbox child runs. */
  sandboxNetwork?: boolean;
  /** Forward `--sandbox-loopback` so local test servers can bind/connect under a denied-network sandbox. */
  sandboxLoopback?: boolean;
  /** Forward `--sandbox-read-isolation` so sandboxed child shells cannot read host files. */
  sandboxReadIsolation?: boolean;
  /** True when the default eval choice fell back to local because no sandbox wrapper exists (AU-154). */
  sandboxFallback?: boolean;
  nodeBin?: string;
  /**
   * Extra flags for every child, appended before the `--` separator. The A/B of
   * `--improve` uses it to hand each side its own prompt variant.
   */
  extraArgv?: string[];
}

/** Child argv for one case; exported so the wiring is unit-testable. */
export function evalChildArgv(opts: EvalRunOptions, goal: string, workspace: string, logFile: string): string[] {
  const argv = [
    opts.cliEntry,
    "-p",
    "-C",
    workspace,
    "--danger-level",
    String(opts.dangerLevel),
    "--max-turns",
    String(opts.maxTurns),
    "--log-file",
    logFile,
  ];
  if (opts.maxOutputTokens !== undefined) argv.push("--max-output-tokens", String(opts.maxOutputTokens));
  if (opts.toolTimeoutMs !== undefined) argv.push("--tool-timeout", String(opts.toolTimeoutMs));
  if (opts.compress !== undefined) argv.push("--compress", String(opts.compress));
  if (opts.repoMap) {
    argv.push("--repo-map");
    if (opts.repoMap.maxTokens !== undefined) argv.push("--repo-map-tokens", String(opts.repoMap.maxTokens));
    if (opts.repoMap.maxSymbols !== undefined) argv.push("--repo-map-symbols", String(opts.repoMap.maxSymbols));
  } else {
    // Ordinary CLI sessions default the map on; eval/improve stay explicit.
    argv.push("--no-repo-map");
  }
  if (opts.planMode) argv.push("--plan");
  if (opts.lsp) {
    argv.push("--lsp");
    if (opts.lsp.config !== undefined) argv.push("--lsp-config", resolve(opts.lsp.config));
  } else {
    // Ordinary CLI sessions default LSP diagnostics on; eval/improve stay explicit.
    argv.push("--no-lsp");
  }
  if (opts.modelConfig !== undefined) argv.push("--model-config", resolve(opts.modelConfig));
  if (opts.fallbackModels !== undefined && opts.fallbackModels.length > 0) {
    argv.push("--fallback-models", opts.fallbackModels.join(","));
  }
  if (opts.contextWindow !== undefined) argv.push("--context-window", String(opts.contextWindow));
  if (opts.noBudget) argv.push("--no-budget");
  if (opts.backend !== undefined) argv.push("--backend", opts.backend);
  if (opts.sandboxNetwork) argv.push("--sandbox-network");
  if (opts.sandboxLoopback) argv.push("--sandbox-loopback");
  if (opts.sandboxReadIsolation) argv.push("--sandbox-read-isolation");
  if (opts.extraArgv) argv.push(...opts.extraArgv);
  // A goal may start with a dash; the separator keeps it out of option parsing.
  argv.push("--", goal);
  return argv;
}

function lastTermination(events: LogEvent[]): Termination | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "termination") return e.term;
  }
  return undefined;
}

function usageFromEvents(events: LogEvent[]): EvalRun["usage"] {
  const all = events.flatMap((e) => (e.type === "usage" ? [e.usage] : []));
  return all.length > 0 ? all.reduce(addUsage) : undefined;
}

/** Read one child's event log back into an EvalRun; never throws. */
export function readChildRun(logFile: string, elapsedMs: number, exitCode: number | null, stderr: string): EvalRun {
  const stderrTail = stderr ? ` | stderr: ${stderr.slice(-300)}` : "";
  try {
    if (!existsSync(logFile)) {
      throw new Error(`no log written at ${logFile}`);
    }
    const events = [...FileEventLog.load(logFile).events];
    const term = lastTermination(events) ?? {
      reason: "error",
      turns: 0,
      lastOutput: `no termination event in ${basename(logFile)} (exit ${exitCode})${stderrTail}`,
    };
    const usage = usageFromEvents(events) ?? term.usage;
    return { term, events, elapsedMs, ...(usage !== undefined ? { usage } : {}) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      term: {
        reason: "error",
        turns: 0,
        lastOutput: `log unreadable (exit ${exitCode}): ${message}${stderrTail}`,
      },
      events: [],
      elapsedMs,
    };
  }
}

/**
 * Environment for an eval child: the workspace is the working directory and
 * no inherited variable may point back into the host repository. `PWD`,
 * `OLDPWD`, `INIT_CWD`, npm metadata and PATH entries can otherwise leak the
 * absolute host checkout path into the agent's process environment.
 */
export function evalChildEnv(
  workspace: string,
  hostRoot = process.cwd(),
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, PWD: workspace, AURIGA_USAGE_FEATURE: "eval" };
  delete env.OLDPWD;
  delete env.INIT_CWD;
  const prefix = hostRoot.endsWith(sep) ? hostRoot : `${hostRoot}${sep}`;
  for (const key of Object.keys(env)) {
    const value = env[key];
    if (typeof value !== "string") continue;
    if (key === "PATH") {
      env.PATH = value
        .split(delimiter)
        .filter((entry) => entry !== hostRoot && !entry.startsWith(prefix))
        .join(delimiter);
      continue;
    }
    if (value === hostRoot || value.startsWith(prefix)) delete env[key];
  }
  return env;
}

/** Spawn one child run per case; an abort signal kills the child. */
export function buildEvalRun(opts: EvalRunOptions): RunCase {
  return async (goal, workspace, signal, caseOptions) => {
    const logDir = resolve(opts.logDir);
    mkdirSync(logDir, { recursive: true });
    const logFile = join(logDir, `${basename(workspace)}.jsonl`);
    const started = Date.now();
    const argv = evalChildArgv(
      { ...opts, maxTurns: caseOptions?.maxTurns ?? opts.maxTurns, cliEntry: resolve(opts.cliEntry) },
      goal,
      workspace,
      logFile,
    );
    const child = spawn(opts.nodeBin ?? process.execPath, argv, {
      cwd: workspace,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      // The child is still a normal CLI session, but its spend belongs to the
      // eval feature, not to interactive chat. Its cwd and env must not expose
      // the host checkout path.
      env: evalChildEnv(workspace),
    });
    const stderr = new BoundedTextBuffer();
    child.stderr.on("data", (d: Buffer) => {
      stderr.append(d.toString());
    });
    child.stdout.on("data", () => undefined); // drain so the child never blocks on a full pipe

    const kill = (): void => {
      terminateProcessTree(child, "SIGKILL");
    };
    if (signal) {
      if (signal.aborted) kill();
      else signal.addEventListener("abort", kill, { once: true });
    }
    const exitCode = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("close", (code) => resolve(code));
    });
    if (signal) signal.removeEventListener("abort", kill);

    return readChildRun(logFile, Date.now() - started, exitCode, stderr.toString());
  };
}

/** Which model answered a run; never carries a credential. */
export interface EvalModelDescriptor {
  kind: string;
  model?: string;
  endpoint?: string;
}

/** Model identity for reports and the history index; never carries a credential. */
export function modelDescriptor(resolved: ModelResolution): EvalModelDescriptor {
  if (resolved.kind === "mock") return { kind: "mock" };
  const endpoint = resolved.kind === "hub" ? resolved.hubUrl : resolved.baseUrl;
  return { kind: resolved.kind, ...(resolved.model !== undefined ? { model: resolved.model } : {}), endpoint };
}

/** How a run was configured; a baseline is only reproducible next to its settings. */
export interface EvalRunSettings {
  maxTurns: number;
  dangerLevel: number;
  retries: number;
  /** Samples per case. */
  runs: number;
  timeoutMs?: number;
  compress?: number;
  repoMap?: import("../context/repo-map.js").RepoMapOptions;
  planMode?: boolean;
  /** Forward `--lsp` (and optional `--lsp-config`) for post-edit diagnostics. */
  lsp?: { config?: string };
  backend?: "local" | "sandbox";
  sandboxLoopback?: boolean;
  sandboxReadIsolation?: boolean;
  /** Set when backend became "local" via automatic missing-wrapper fallback, not explicit opt-out. */
  sandboxFallback?: boolean;
  model?: EvalModelDescriptor;
}

/** One case on one side of a comparison. */
export interface CaseSide {
  passed: boolean;
  /** Mean over the side's samples. */
  turns: number;
  elapsedMs: number;
  usage?: TokenUsage;
  /** Share of samples that passed; present when the case was sampled more than once. */
  passRate?: number;
  /** Samples behind these numbers. */
  runs: number;
  /** True when any sample on this side ended on an infrastructure error. */
  infraError?: boolean;
}

/** One case on both sides of a comparison. */
export interface CaseComparison {
  caseName: string;
  /** Present when the baseline run has this case. */
  baseline?: CaseSide;
  /** Present when the candidate run has this case. */
  candidate?: CaseSide;
  turnsDelta?: number;
  elapsedMsDelta?: number;
  /** Present only when both sides reported usage. */
  tokensDelta?: number;
}

/** A run judged against a report saved by `--eval-out`. */
export interface EvalComparison {
  /** Set path recorded in the baseline report. */
  baselineSet: string;
  judgement: EvalJudgement;
  /** Baseline order first, then the cases that only exist in the candidate. */
  cases: CaseComparison[];
  /** Set when the two runs do not cover the same cases, so their totals compare different sets. */
  warning?: string;
}

/** The recorded fields of one result or sample. */
function sampleFields(s: EvalSample): Record<string, unknown> {
  return {
    passed: s.passed,
    reason: s.reason ?? null,
    turns: s.turns,
    elapsedMs: s.elapsedMs,
    attempts: s.attempts,
    timedOut: s.timedOut,
    ...(s.terminationReason !== undefined ? { terminationReason: s.terminationReason } : {}),
    ...(s.infraError ? { infraError: true } : {}),
    ...(s.maxTurns !== undefined ? { maxTurns: s.maxTurns } : {}),
    ...(s.usage !== undefined ? { usage: s.usage } : {}),
    ...(s.detail !== undefined ? { detail: s.detail } : {}),
    ...(s.lastOutput !== undefined ? { lastOutput: s.lastOutput } : {}),
  };
}

function resultFields(r: EvalResult): Record<string, unknown> {
  return {
    caseName: r.caseName,
    ...sampleFields(r),
    ...(r.passRate !== undefined ? { passRate: r.passRate } : {}),
    ...(r.samples !== undefined ? { samples: r.samples.map(sampleFields) } : {}),
  };
}

/**
 * Machine-readable report; stable field order so diffs between runs are
 * readable. `spread`, `settings` and `compare` are written only when there is
 * something to say, so a plain run keeps the shape it had before they existed.
 * A sampled case also carries its pass rate and its samples.
 */
export function formatEvalReport(
  setPath: string,
  summary: EvalSummary,
  extra: { settings?: EvalRunSettings; compare?: EvalComparison } = {},
): string {
  const spread = estimateSpread(summary);
  return `${JSON.stringify(
    {
      set: setPath,
      passRate: summary.passRate,
      totalTurns: summary.totalTurns,
      totalElapsedMs: summary.totalElapsedMs,
      ...(summary.totalUsage !== undefined ? { totalUsage: summary.totalUsage } : {}),
      ...(summary.infraErrors !== undefined && summary.infraErrors > 0 ? { infraErrors: summary.infraErrors } : {}),
      results: summary.results.map(resultFields),
      ...(spread !== undefined ? { spread } : {}),
      ...(extra.settings !== undefined ? { settings: extra.settings } : {}),
      ...(extra.compare !== undefined ? { compare: extra.compare } : {}),
    },
    null,
    2,
  )}\n`;
}

/** Settings block for the report, taken from the same options the run used. */
export function evalRunSettings(
  run: EvalRunOptions,
  suite: { caseTimeoutMs?: number; retries?: number; runs?: number },
  model?: EvalModelDescriptor,
): EvalRunSettings {
  return {
    maxTurns: run.maxTurns,
    dangerLevel: run.dangerLevel,
    retries: suite.retries ?? 0,
    runs: suite.runs ?? 1,
    ...(suite.caseTimeoutMs !== undefined ? { timeoutMs: suite.caseTimeoutMs } : {}),
    ...(run.compress !== undefined ? { compress: run.compress } : {}),
    ...(run.repoMap !== undefined ? { repoMap: run.repoMap } : {}),
    ...(run.planMode ? { planMode: true } : {}),
    ...(run.lsp !== undefined ? { lsp: run.lsp } : {}),
    ...(run.backend !== undefined ? { backend: run.backend } : {}),
    ...(run.sandboxLoopback ? { sandboxLoopback: true } : {}),
    ...(run.sandboxReadIsolation ? { sandboxReadIsolation: true } : {}),
    ...(run.sandboxFallback ? { sandboxFallback: true } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}

const TERMINATION_REASONS: readonly TerminationReason[] = ["completed", "max_turns", "loop_detected", "error", "aborted"];

function isTerminationReason(x: unknown): x is TerminationReason {
  return typeof x === "string" && (TERMINATION_REASONS as readonly string[]).includes(x);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function nonNegativeNumber(x: unknown, where: string): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0) {
    throw new Error(`${where}: expected a non-negative number`);
  }
  return x;
}

function readUsage(x: unknown, where: string): TokenUsage | undefined {
  if (x === undefined || x === null) return undefined;
  if (!isRecord(x)) throw new Error(`${where}: expected a token usage object`);
  return {
    promptTokens: nonNegativeNumber(x.promptTokens, `${where}.promptTokens`),
    completionTokens: nonNegativeNumber(x.completionTokens, `${where}.completionTokens`),
    totalTokens: nonNegativeNumber(x.totalTokens, `${where}.totalTokens`),
  };
}

/** Validate the recorded fields of one result or sample; `at` names its location. */
function parseSampleFields(r: Record<string, unknown>, at: string): EvalSample {
  if (typeof r.passed !== "boolean") throw new Error(`${at}.passed: expected a boolean`);
  if (
    r.maxTurns !== undefined &&
    (typeof r.maxTurns !== "number" || !Number.isInteger(r.maxTurns) || r.maxTurns < 1)
  ) {
    throw new Error(`${at}.maxTurns: expected a positive integer`);
  }
  const usage = readUsage(r.usage, `${at}.usage`);
  if (r.terminationReason !== undefined && !isTerminationReason(r.terminationReason)) {
    throw new Error(`${at}.terminationReason: expected a termination reason`);
  }
  if (r.infraError !== undefined && typeof r.infraError !== "boolean") {
    throw new Error(`${at}.infraError: expected a boolean`);
  }
  return {
    passed: r.passed,
    turns: nonNegativeNumber(r.turns, `${at}.turns`),
    elapsedMs: nonNegativeNumber(r.elapsedMs, `${at}.elapsedMs`),
    // Absent in a hand-written baseline: a case that was never retried.
    attempts: typeof r.attempts === "number" && r.attempts >= 1 ? Math.floor(r.attempts) : 1,
    timedOut: r.timedOut === true,
    ...(typeof r.terminationReason === "string" ? { terminationReason: r.terminationReason } : {}),
    ...(r.infraError === true ? { infraError: true } : {}),
    ...(typeof r.maxTurns === "number" ? { maxTurns: r.maxTurns } : {}),
    ...(typeof r.reason === "string" ? { reason: r.reason } : {}),
    ...(typeof r.detail === "string" ? { detail: r.detail } : {}),
    ...(typeof r.lastOutput === "string" ? { lastOutput: r.lastOutput } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };
}

/** Read the document behind a report: its summary plus the set path it names. */
function parseReportDocument(text: string, where: string): { set: string; summary: EvalSummary } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where}: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isRecord(data)) throw new Error(`${where}: expected an object`);
  if (!Array.isArray(data.results)) throw new Error(`${where}.results: expected an array`);

  const results: EvalResult[] = data.results.map((r, i): EvalResult => {
    const at = `${where}.results[${i}]`;
    if (!isRecord(r)) throw new Error(`${at}: expected an object`);
    if (typeof r.caseName !== "string" || r.caseName.length === 0) {
      throw new Error(`${at}.caseName: expected a non-empty string`);
    }
    const result: EvalResult = { caseName: r.caseName, ...parseSampleFields(r, at) };
    if (r.samples !== undefined && r.samples !== null) {
      if (!Array.isArray(r.samples) || r.samples.length < 2) {
        throw new Error(`${at}.samples: expected at least two samples`);
      }
      const samples = r.samples.map((s, j) => {
        const sampleAt = `${at}.samples[${j}]`;
        if (!isRecord(s)) throw new Error(`${sampleAt}: expected an object`);
        return parseSampleFields(s, sampleAt);
      });
      result.samples = samples;
      // A report without the per-case rate still has the count behind it.
      if (r.passRate === undefined || r.passRate === null) {
        result.passRate = samples.filter((s) => s.passed).length / samples.length;
      }
    }
    if (r.passRate !== undefined && r.passRate !== null) {
      const rate = nonNegativeNumber(r.passRate, `${at}.passRate`);
      if (rate > 1) throw new Error(`${at}.passRate: expected a number between 0 and 1`);
      result.passRate = rate;
    }
    return result;
  });

  const summary: EvalSummary = {
    passRate: nonNegativeNumber(data.passRate, `${where}.passRate`),
    totalTurns: nonNegativeNumber(data.totalTurns, `${where}.totalTurns`),
    totalElapsedMs: nonNegativeNumber(data.totalElapsedMs, `${where}.totalElapsedMs`),
    results,
  };
  const totalUsage = readUsage(data.totalUsage, `${where}.totalUsage`);
  if (totalUsage !== undefined) summary.totalUsage = totalUsage;
  if (data.infraErrors !== undefined && data.infraErrors !== null) {
    if (typeof data.infraErrors !== "number" || !Number.isInteger(data.infraErrors) || data.infraErrors < 0) {
      throw new Error(`${where}.infraErrors: expected a non-negative integer`);
    }
    if (data.infraErrors > 0) summary.infraErrors = data.infraErrors;
  }
  return { set: typeof data.set === "string" ? data.set : "(unknown)", summary };
}

/**
 * Read a report written by `--eval-out` back into a summary. Every malformed
 * part fails with its location: a baseline that is quietly misread would judge
 * a candidate against numbers that never happened.
 */
export function parseEvalReport(text: string, where = "eval report"): EvalSummary {
  return parseReportDocument(text, where).summary;
}

/** Load a saved report to judge a run against. */
export function loadEvalReport(path: string): { set: string; summary: EvalSummary } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`eval baseline ${path}: not readable (${err instanceof Error ? err.message : String(err)})`);
  }
  return parseReportDocument(text, `eval baseline ${path}`);
}

function sideOf(r: EvalResult): CaseSide {
  return {
    passed: r.passed,
    turns: r.turns,
    elapsedMs: r.elapsedMs,
    ...(r.usage !== undefined ? { usage: r.usage } : {}),
    ...(r.passRate !== undefined ? { passRate: r.passRate } : {}),
    ...(r.infraError ? { infraError: true } : {}),
    runs: r.samples?.length ?? 1,
  };
}

/** One decimal, like the means the case numbers are made of. */
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Judge a run against a saved baseline: totals decide, cases show where the difference is. */
export function compareEvalRuns(
  baselineSet: string,
  baseline: EvalSummary,
  candidate: EvalSummary,
  policy?: CostPolicy,
): EvalComparison {
  const judgement = judgeEvalDiff(compareEval(baseline, candidate), policy);
  const baseByName = new Map(baseline.results.map((r) => [r.caseName, r]));
  const candByName = new Map(candidate.results.map((r) => [r.caseName, r]));
  const names = [
    ...baseline.results.map((r) => r.caseName),
    ...candidate.results.map((r) => r.caseName).filter((n) => !baseByName.has(n)),
  ];
  const cases: CaseComparison[] = names.map((caseName): CaseComparison => {
    const b = baseByName.get(caseName);
    const c = candByName.get(caseName);
    const tokensDelta = b?.usage && c?.usage ? c.usage.totalTokens - b.usage.totalTokens : undefined;
    return {
      caseName,
      ...(b ? { baseline: sideOf(b) } : {}),
      ...(c ? { candidate: sideOf(c) } : {}),
      ...(b && c ? { turnsDelta: round1(c.turns - b.turns), elapsedMsDelta: c.elapsedMs - b.elapsedMs } : {}),
      ...(tokensDelta !== undefined ? { tokensDelta } : {}),
    };
  });
  const sameCases = cases.every((c) => c.baseline !== undefined && c.candidate !== undefined);
  return {
    baselineSet,
    judgement,
    cases,
    ...(sameCases ? {} : { warning: "the two runs do not cover the same cases, so their totals compare different sets" }),
  };
}

function delta(n: number, unit = ""): string {
  if (n === 0) return "(=)";
  return `(${n > 0 ? "+" : ""}${n}${unit})`;
}

/** PASS/FAIL for a single sample; "4/5 pass" when the case was sampled. */
function status(side: CaseSide): string {
  const base = side.passRate === undefined ? (side.passed ? "PASS" : "FAIL") : `${Math.round(side.passRate * side.runs)}/${side.runs} pass`;
  return side.infraError ? `${base} [infra error]` : base;
}

function caseLine(c: CaseComparison): string {
  if (!c.baseline || !c.candidate) return `  ${c.caseName}: only in ${c.baseline ? "baseline" : "candidate"}`;
  const b = c.baseline;
  const r = c.candidate;
  const parts = [`${status(b)}→${status(r)}`];
  parts.push(`turns ${b.turns}→${r.turns} ${delta(c.turnsDelta ?? 0)}`);
  parts.push(`time ${b.elapsedMs}ms→${r.elapsedMs}ms ${delta(c.elapsedMsDelta ?? 0, "ms")}`);
  if (c.tokensDelta !== undefined && b.usage && r.usage) {
    parts.push(`tokens ${b.usage.totalTokens}→${r.usage.totalTokens} ${delta(c.tokensDelta)}`);
  }
  return `  ${c.caseName}: ${parts.join("  ")}`;
}

/** Human-readable comparison for the progress channel; the verdict block is the judgement's. */
export function formatEvalComparison(comparison: EvalComparison): string {
  const lines = [`[eval] compared with ${comparison.baselineSet}`, formatJudgement(comparison.judgement)];
  for (const c of comparison.cases) lines.push(caseLine(c));
  if (comparison.warning) lines.push(`  ! ${comparison.warning}`);
  return lines.join("\n");
}

/** Write the report where `--eval-out` points, creating the directory: the same bytes as stdout. */
export function writeEvalReport(path: string, report: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, report, "utf8");
}

export interface EvalOutcome {
  report: string;
  /** Present when the run was judged against a baseline. */
  comparison?: EvalComparison;
  exitCode: number;
}

/**
 * Turn a finished run into its report and exit code. The exit code still only
 * says whether cases passed; a cost regression with every case green is exit 0
 * and shows up in the comparison.
 */
export function finishEvalRun(
  setPath: string,
  summary: EvalSummary,
  options: { settings: EvalRunSettings; baseline?: { set: string; summary: EvalSummary } },
): EvalOutcome {
  const comparison = options.baseline
    ? compareEvalRuns(options.baseline.set, options.baseline.summary, summary)
    : undefined;
  return {
    report: formatEvalReport(setPath, summary, { settings: options.settings, ...(comparison ? { compare: comparison } : {}) }),
    ...(comparison ? { comparison } : {}),
    exitCode: evalExitCode(summary),
  };
}

/** Any case that did not pass — including a timeout — makes the command fail. */
export function evalExitCode(summary: EvalSummary): number {
  return summary.results.every((r) => r.passed) ? 0 : 1;
}

export interface EvalCommandOptions {
  setPath: string;
  repo?: string;
  linkDirs?: string[];
  caseTimeoutMs?: number;
  /** Explicit override for all case timeouts (takes precedence over case.timeoutMs). */
  caseTimeoutOverrideMs?: number;
  retries?: number;
  /** Samples per case (default 1). */
  runs?: number;
  run: EvalRunOptions;
  /** Progress line sink (stderr in the CLI): one line per sample and one per case. */
  onProgress?: (line: string) => void;
}

/** Load a set, run it, and return the summary. */
export async function runEvalSuite(options: EvalCommandOptions): Promise<EvalSummary> {
  const isRealDir = statSync(options.setPath).isDirectory();
  const repoPath = options.repo ?? (isRealDir ? process.cwd() : undefined);
  const cases = isRealDir ? loadRealEvalSet(options.setPath, repoPath!) : loadEvalSet(options.setPath);
  const caseTimeoutMs = resolveEvalCaseTimeout(options.caseTimeoutMs);
  const suiteOptions: Parameters<typeof runEvalSet>[2] = {
    ...(repoPath !== undefined
      ? { repo: { path: repoPath, ...(options.linkDirs ? { linkDirs: options.linkDirs } : {}) } }
      : {}),
    caseTimeoutMs,
    ...(options.caseTimeoutOverrideMs !== undefined ? { caseTimeoutOverrideMs: options.caseTimeoutOverrideMs } : {}),
    ...(options.retries !== undefined ? { retries: options.retries } : {}),
    ...(options.runs !== undefined ? { runs: options.runs } : {}),
    ...(options.onProgress !== undefined
      ? {
          onResult: (r) =>
            options.onProgress?.(
              `[eval] ${r.passed ? "PASS" : "FAIL"} ${r.caseName} reason=${r.reason ?? "?"} turns=${r.turns} elapsed=${r.elapsedMs}ms attempts=${r.attempts}` +
                `${r.timedOut ? " (timed out)" : ""}${r.infraError ? " (infra error)" : ""}${r.usage ? ` tokens=${r.usage.totalTokens}` : ""}` +
                `${r.passRate !== undefined ? ` passRate=${r.passRate}` : ""}`,
            ),
          onSample: (x) =>
            options.onProgress?.(
              `[eval]   ${x.caseName} sample ${x.run}/${x.runs} ${x.passed ? "PASS" : "FAIL"} turns=${x.turns} elapsed=${x.elapsedMs}ms attempts=${x.attempts}` +
                `${x.timedOut ? " (timed out)" : ""}${x.infraError ? " (infra error)" : ""}${x.usage ? ` tokens=${x.usage.totalTokens}` : ""}`,
            ),
        }
      : {}),
  };
  const run = buildEvalRun(options.run);
  return runEvalSet(cases, run, suiteOptions);
}
