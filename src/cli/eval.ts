import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { FileEventLog } from "../log/file-event-log.js";
import { loadEvalSet } from "../eval/load.js";
import { runEvalSet, type EvalRun, type EvalSummary, type RunCase } from "../eval/runner.js";
import { addUsage } from "../model/usage.js";
import type { LogEvent } from "../log/events.js";
import type { Termination } from "../types.js";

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
  compress?: number;
  modelConfig?: string;
  nodeBin?: string;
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
  if (opts.compress !== undefined) argv.push("--compress", String(opts.compress));
  if (opts.modelConfig !== undefined) argv.push("--model-config", opts.modelConfig);
  argv.push(goal);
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

/** Spawn one child run per case; an abort signal kills the child. */
export function buildEvalRun(opts: EvalRunOptions): RunCase {
  return async (goal, workspace, signal) => {
    mkdirSync(opts.logDir, { recursive: true });
    const logFile = join(opts.logDir, `${basename(workspace)}.jsonl`);
    const started = Date.now();
    const child = spawn(opts.nodeBin ?? process.execPath, evalChildArgv(opts, goal, workspace, logFile), {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.stdout.on("data", () => undefined); // drain so the child never blocks on a full pipe

    const kill = (): void => {
      child.kill("SIGKILL");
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

    return readChildRun(logFile, Date.now() - started, exitCode, stderr);
  };
}

/** Machine-readable report; stable field order so diffs between runs are readable. */
export function formatEvalReport(setPath: string, summary: EvalSummary): string {
  return `${JSON.stringify(
    {
      set: setPath,
      passRate: summary.passRate,
      totalTurns: summary.totalTurns,
      totalElapsedMs: summary.totalElapsedMs,
      ...(summary.totalUsage !== undefined ? { totalUsage: summary.totalUsage } : {}),
      results: summary.results.map((r) => ({
        caseName: r.caseName,
        passed: r.passed,
        reason: r.reason ?? null,
        turns: r.turns,
        elapsedMs: r.elapsedMs,
        attempts: r.attempts,
        timedOut: r.timedOut,
        ...(r.usage !== undefined ? { usage: r.usage } : {}),
        ...(r.lastOutput !== undefined ? { lastOutput: r.lastOutput } : {}),
      })),
    },
    null,
    2,
  )}\n`;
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
  retries?: number;
  run: EvalRunOptions;
  /** Per-case progress line sink (stderr in the CLI). */
  onProgress?: (line: string) => void;
}

/** Load a set, run it, and return the summary. */
export async function runEvalSuite(options: EvalCommandOptions): Promise<EvalSummary> {
  const cases = loadEvalSet(options.setPath);
  const suiteOptions: Parameters<typeof runEvalSet>[2] = {
    ...(options.repo !== undefined
      ? { repo: { path: options.repo, ...(options.linkDirs ? { linkDirs: options.linkDirs } : {}) } }
      : {}),
    ...(options.caseTimeoutMs !== undefined ? { caseTimeoutMs: options.caseTimeoutMs } : {}),
    ...(options.retries !== undefined ? { retries: options.retries } : {}),
    ...(options.onProgress !== undefined
      ? {
          onResult: (r) =>
            options.onProgress?.(
              `[eval] ${r.passed ? "PASS" : "FAIL"} ${r.caseName} reason=${r.reason ?? "?"} turns=${r.turns} elapsed=${r.elapsedMs}ms attempts=${r.attempts}` +
                `${r.timedOut ? " (timed out)" : ""}${r.usage ? ` tokens=${r.usage.totalTokens}` : ""}`,
            ),
        }
      : {}),
  };
  const run = buildEvalRun(options.run);
  return runEvalSet(cases, run, suiteOptions);
}
