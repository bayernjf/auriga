import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDangerLevel, type CliArgs } from "./args.js";
import {
  evalRunSettings,
  finishEvalRun,
  modelDescriptor,
  resolveEvalCaseTimeout,
  runEvalSuite,
  type EvalRunOptions,
} from "./eval.js";
import type { ModelResolution } from "../model/config.js";
import {
  appendHistoryEntry,
  compareHistoryEntries,
  gitHead,
  historyEntryFromSummary,
  previousEntryFor,
  readHistory,
} from "../eval/history.js";
import { formatJudgement } from "../eval/verdict.js";
import { DEFAULT_EVAL_HISTORY_PATH } from "./history.js";

/** One suite in the fixed regression set (`evals/regression.json`). */
export interface RegressionSuite {
  name: string;
  /** Eval set: a JSON set file or a real-eval directory, relative to the cwd. */
  set: string;
  /** Repo the cases are checked out from (real-repo sets need it). */
  repo?: string;
  linkDirs?: string[];
  runs?: number;
}

export interface RegressionManifest {
  version: 1;
  description?: string;
  suites: RegressionSuite[];
}

const SUITE_NAME = /^[a-z0-9][a-z0-9-]*$/i;

/** Load and validate the fixed regression manifest; a bad manifest fails before anything is spent. */
export function loadRegressionManifest(path: string): RegressionManifest {
  if (!existsSync(path)) throw new Error(`regression manifest not found: ${path}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`regression manifest ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const obj = parsed as Record<string, unknown> | null;
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) throw new Error(`regression manifest ${path}: expected a JSON object`);
  if (obj.version !== 1) throw new Error(`regression manifest ${path}: version must be 1`);
  if (!Array.isArray(obj.suites) || obj.suites.length === 0) throw new Error(`regression manifest ${path}: suites must be a non-empty array`);
  const seen = new Set<string>();
  const suites: RegressionSuite[] = obj.suites.map((raw, i) => {
    const s = raw as Record<string, unknown> | null;
    const where = `regression manifest ${path}: suites[${i}]`;
    if (typeof s !== "object" || s === null) throw new Error(`${where}: expected an object`);
    if (typeof s.name !== "string" || !SUITE_NAME.test(s.name)) throw new Error(`${where}: name must match ${SUITE_NAME}`);
    if (seen.has(s.name)) throw new Error(`${where}: duplicate suite name "${s.name}"`);
    seen.add(s.name);
    if (typeof s.set !== "string" || !s.set.trim()) throw new Error(`${where}: set must be a non-empty path`);
    if (s.repo !== undefined && typeof s.repo !== "string") throw new Error(`${where}: repo must be a string`);
    if (s.linkDirs !== undefined && (!Array.isArray(s.linkDirs) || s.linkDirs.some((d) => typeof d !== "string")))
      throw new Error(`${where}: linkDirs must be an array of strings`);
    if (s.runs !== undefined && (!Number.isInteger(s.runs) || (s.runs as number) < 1)) throw new Error(`${where}: runs must be a positive integer`);
    return {
      name: s.name,
      set: s.set,
      ...(s.repo !== undefined ? { repo: s.repo } : {}),
      ...(s.linkDirs !== undefined ? { linkDirs: s.linkDirs as string[] } : {}),
      ...(s.runs !== undefined ? { runs: s.runs as number } : {}),
    };
  });
  return { version: 1, ...(typeof obj.description === "string" ? { description: obj.description } : {}), suites };
}

export interface RegressionContext {
  usingMock: boolean;
  resolved: ModelResolution;
  version: string;
}

const USAGE = "Usage: auriga regression [<manifest>] [--eval-runs N] [--eval-history PATH] [--log-dir DIR]\n";

/**
 * `auriga regression [manifest]`: run the fixed regression set (default
 * `evals/regression.json`) suite by suite, write each report, append one
 * history entry per suite and print the verdict of each suite against its own
 * previous entry — noise-aware when the runs were sampled, so a same-version
 * rerun is not mistaken for a code regression (or the reverse).
 */
export async function runRegressionCommand(args: CliArgs, ctx: RegressionContext): Promise<void> {
  if (ctx.usingMock) {
    process.stderr.write("auriga regression requires a real model: an eval run must execute real tool calls, not the scripted demo.\n");
    process.exitCode = 2;
    return;
  }
  const words = args.goal.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const cwd = args.cwd ?? process.cwd();
  const manifestPath = words[0] ?? join("evals", "regression.json");
  let manifest: RegressionManifest;
  try {
    manifest = loadRegressionManifest(manifestPath);
  } catch (err) {
    process.stderr.write(`[regression] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  const historyPath = args.evalHistory ?? join(cwd, DEFAULT_EVAL_HISTORY_PATH);
  const outDir = dirname(resolve(historyPath));
  const reportDir = join(outDir, "regression");
  const logRoot = args.logDir ?? join(outDir, "regression-logs");
  mkdirSync(reportDir, { recursive: true });

  const cliEntry = fileURLToPath(new URL("../cli.js", import.meta.url));
  const descriptor = modelDescriptor(ctx.resolved);
  const commit = gitHead(cwd);
  let failedSuites = 0;
  let failedCases = 0;

  for (const suiteDef of manifest.suites) {
    const run: EvalRunOptions = {
      cliEntry,
      logDir: join(logRoot, suiteDef.name),
      maxTurns: args.maxTurns,
      dangerLevel: resolveDangerLevel(args.dangerLevel ?? 3),
      ...(args.maxOutputTokens !== undefined ? { maxOutputTokens: args.maxOutputTokens } : {}),
      ...(args.toolTimeoutMs !== undefined ? { toolTimeoutMs: args.toolTimeoutMs } : {}),
      ...(args.compress !== undefined ? { compress: args.compress } : {}),
      ...(args.modelConfig !== undefined ? { modelConfig: args.modelConfig } : {}),
      ...(args.contextWindow !== undefined ? { contextWindow: args.contextWindow } : {}),
      ...(args.noBudget ? { noBudget: true } : {}),
    };
    const runs = suiteDef.runs ?? args.evalRuns;
    const suiteOptions = {
      setPath: suiteDef.set,
      run,
      ...(suiteDef.repo !== undefined ? { repo: suiteDef.repo } : {}),
      ...(suiteDef.linkDirs !== undefined ? { linkDirs: suiteDef.linkDirs } : {}),
      caseTimeoutMs: resolveEvalCaseTimeout(args.evalTimeout),
      ...(args.evalTimeout !== undefined ? { caseTimeoutOverrideMs: args.evalTimeout } : {}),
      ...(args.evalRetries !== undefined ? { retries: args.evalRetries } : {}),
      ...(runs !== undefined ? { runs } : {}),
      onProgress: (line: string) => process.stderr.write(`${line}\n`),
    };
    try {
      const summary = await runEvalSuite(suiteOptions);
      const outcome = finishEvalRun(suiteDef.set, summary, { settings: evalRunSettings(run, suiteOptions, descriptor) });
      const reportPath = join(reportDir, `${suiteDef.name}.json`);
      writeFileSync(reportPath, outcome.report);
      const previous = previousEntryFor(readHistory(historyPath), suiteDef.set);
      const entry = historyEntryFromSummary(summary, {
        set: suiteDef.set,
        auriga: ctx.version,
        ...(commit !== undefined ? { commit } : {}),
        model: descriptor,
        report: reportPath,
      });
      appendHistoryEntry(historyPath, entry);
      const passedCases = summary.results.filter((r) => r.passed).length;
      failedCases += summary.results.length - passedCases;
      if (outcome.exitCode !== 0) failedSuites += 1;
      process.stdout.write(
        `[regression] ${suiteDef.name}: ${passedCases}/${summary.results.length} cases (passRate ${(summary.passRate * 100).toFixed(1)}%), turns ${summary.totalTurns}, elapsed ${summary.totalElapsedMs}ms${
          entry.totalTokens !== undefined ? `, tokens ${entry.totalTokens}` : ""
        }\n`,
      );
      if (previous) {
        const judgement = compareHistoryEntries(previous, entry);
        process.stdout.write(`[regression] ${suiteDef.name} vs previous (${previous.at}):\n${formatJudgement(judgement)}\n`);
      } else {
        process.stdout.write(`[regression] ${suiteDef.name}: first entry for this set in ${historyPath}\n`);
      }
      process.stdout.write(`[regression] ${suiteDef.name}: report ${reportPath}\n`);
    } catch (err) {
      process.stderr.write(`[regression] ${suiteDef.name}: ${err instanceof Error ? err.message : String(err)}\n`);
      failedSuites += 1;
    }
  }
  process.exitCode = failedSuites > 0 ? 1 : 0;
  process.stderr.write(
    `[regression] ${manifest.suites.length} suite(s), ${failedSuites} not fully passing (${failedCases} case(s) failed); history ${historyPath}\n`,
  );
}