#!/usr/bin/env node
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";
import { resumeAgentLoop, runAgentLoop, type LoopDeps } from "./loop/loop.js";
import { MockAdapter } from "./model/mock.js";
import { OpenAIAdapter } from "./model/openai.js";
import { FallbackModelAdapter } from "./model/fallback.js";
import {
  ModelKitAdapter,
  flushHubUsage,
  listHubModels,
  type ModelKitConfig,
} from "./model/kit.js";
import { resolveModel, type FallbackModelSpec, type ModelResolution } from "./model/config.js";
import { usageDimensionsFromEnv } from "./model/usage-dimensions.js";
import type { ModelCatalog, ModelOption } from "./model/catalog.js";
import { loadMcpConfig } from "./mcp/config.js";
import type { McpServerEntry } from "./mcp/config.js";
import { closeMcpServers, connectMcpServers, mcpRootsForCwd } from "./mcp/load.js";
import { createModelSamplingHandler } from "./mcp/sampling.js";
import { MapPluginHost } from "./plugin/host.js";
import { FileEventLog } from "./log/file-event-log.js";
import type { EventLog } from "./log/event-log.js";
import type { ModelAdapter } from "./model/adapter.js";
import type { Message, Termination } from "./types.js";
import type { EvalSummary, RunCase } from "./eval/runner.js";
import { getBaselineEvalSet } from "./eval/eval-set.js";
import { loadEvalSet } from "./eval/load.js";
import { loadRealEvalSet } from "./eval/real.js";
import { ModelProposalGenerator, ModelStrategyProposalGenerator } from "./analysis/model-proposal.js";
import { BudgetExceeded, reviewBudgetPlan, type ImprovementBudget } from "./improvement/budget.js";
import { interactiveReviewer, type Ask } from "./approval/interactive.js";
import { loadPromptFile, savePromptFile, writePromptVariant } from "./improvement/prompt-store.js";
import { loadStrategyFile, saveStrategyFile } from "./improvement/strategy-store.js";
import { DEFAULT_IMPROVEMENT_STRATEGY } from "./improvement/strategy.js";
import { VersionedStrategy } from "./improvement/versioned-strategy.js";
import { runImprove } from "./cli/improve.js";
import type { ImprovementPipeline, ImprovementSuiteOptions } from "./improvement/pipeline.js";
import { loadImprovementPipeline } from "./improvement/pipeline-loader.js";
import { loadPipelineFile, savePipelineFile } from "./improvement/pipeline-store.js";
import { buildEvalRun, evalBackendChoice, evalBackendRefusal, evalRunSettings, evalSandboxFallbackNotice, finishEvalRun, formatEvalComparison, loadEvalReport, modelDescriptor, resolveEvalCaseTimeout, runEvalSuite, writeEvalReport } from "./cli/eval.js";
import { SkillCatalog } from "./skill/catalog.js";
import { renderSkillInvocation } from "./skill/invoke.js";
import { collectAgentsMd, discoverSkillDirs } from "./context/workspace.js";
import type { Skill } from "./skill/types.js";
import { SemanticMemoryStore } from "./memory/semantic-store.js";
import { renderMemoryIndex } from "./memory/index-render.js";
import { applyDream, proposeDream, type DreamReviewer } from "./memory/dream.js";
import { listSnapshots, rollbackToSnapshot } from "./memory/versions.js";
import { formatMemoryAbReport, formatMemoryAbSummary, loadMemoryAbSet, runMemoryAb } from "./eval/memory-ab.js";
import { runTraceCommand } from "./cli/trace.js";
import { runSessionsCommand } from "./cli/sessions.js";
import { runHistoryCommand } from "./cli/history.js";
import { runRegressionCommand } from "./cli/regression.js";
import { appendHistoryEntry, compareHistoryEntries, gitHead, historyEntryFromSummary, previousEntryFor, readHistory } from "./eval/history.js";
import { PlanController, PlanPermission, PlanStore, planSummary } from "./plan/plan.js";
import { PlanModeAssembler } from "./plan/assembler.js";
import { updatePlanTool } from "./plan/tool.js";
import { CheckpointStore } from "./checkpoint/checkpoint.js";
import { runCheckpointCommand, runPlanExecuteCommand, runPlanManagementCommand } from "./cli/plan-checkpoint.js";
import { LspDiagnosticsService } from "./lsp/diagnostics.js";
import { loadLspServers, type LspServerSpec } from "./lsp/config.js";

/** Workspace-relative default for the semantic memory store (design 14 §5.1). */
const DEFAULT_MEMORY_FILE = ".auriga/memory.jsonl";
import { buildRuntime } from "./host/runtime.js";
import { loadHookSettings } from "./host/hooks/settings.js";
import { SettingsHooks } from "./host/hooks/settings-hooks.js";
import { SessionStore, isSessionId } from "./host/session/store.js";
import { effectiveLsp, effectiveRepoMap, parseArgs, resolveDangerLevel, type CliArgs } from "./cli/args.js";
import { resolveBackendKind } from "./execution/index.js";
import { sandboxAvailable, sandboxUnavailableError } from "./tools/sandbox.js";
import { exitCodeForReason } from "./cli/exit.js";
import { acpSelfCheck, formatDoctorReport, runDoctor } from "./cli/doctor.js";
import { AuthLoginError, runAuthLogin } from "./cli/auth.js";
import { runUpdateCommand } from "./cli/update.js";
import { runStatsCommand } from "./cli/stats.js";
import { appendInputLine, composedText } from "./cli/interactive-input.js";
import { DangerLevelPermission } from "./permission/danger-level.js";
import { InteractivePermission } from "./permission/ask.js";
import { TextRun } from "./ui/text-run.js";
import { renderDiff } from "./ui/diff.js";
import { formatElapsed, renderOutputPreview, renderToolSettle, renderToolStart } from "./ui/tool-card.js";
import { TerminalWriter } from "./ui/terminal.js";
import { themeForStream } from "./ui/theme.js";
import { completeCommandArg, completeSkillToken, completeSlash, findCommand, formatCommands, parseSlash } from "./ui/commands.js";
import { atToken, completeAt } from "./ui/complete.js";
import type { DangerLevel, Permission } from "./types.js";

const PKG = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string; engines?: { node?: string } };
const AURIGA_VERSION: string = PKG.version;
const NODE_ENGINES: string = PKG.engines?.node ?? "";

function helpText(): string {
  return `auriga ${AURIGA_VERSION} — model + tool loop in your terminal

Usage:
  auriga [options] "<goal>"
  auriga --improve --log-file <failed-run.jsonl> [options]
  auriga --dream --log-file <run.jsonl> | --log-dir <runs-dir> --out <dir> [options]
  auriga --dream --apply <dir> [options]
  auriga --eval <set.json> [--eval-repo <repo>] [options]
  auriga doctor [--model-config <path>]
  auriga auth login [--model-config <path>]
  auriga stats [--since 7d] [--json] [--cwd <dir>]
  auriga trace <session-id | last | path> [--json]
  auriga sessions verify [<session-id | last | path>] [--json]
  auriga sessions search <query...> [--project <dir>] [--since <window>] [--failure <type>] [--json]
  auriga sessions tree [<session-id | last | path>] [--project <dir>] [--json]
  auriga sessions fork <session-id | last | path> [--at <line>] [--session-id <uuid>] [--json]
  auriga history [<history-file>] [--json]
  auriga regression [<manifest>] [options]
  auriga plan list | show <id> | approve <id> | execute <id>
  auriga checkpoint create | list | show <id> | restore <id> --out <dir>
  auriga update

Run:
  -p, --print              Non-interactive; stdout is only the result
  -C, --cwd <dir>          Working directory (default: current directory)
  --max-turns <n>          Turn cap (default: 50)
  --max-output-tokens <n>  Tool output cap (default: 8000)
  --tool-timeout <ms>      Per-tool executor timeout; 0 disables the default guard (default: 120000)
  --danger-level <0-3>     Maximum allowed tool danger (default: 1)
  --dangerously-skip-permissions  Same as --danger-level 3
  --permission-mode <mode> default (keep the current level) | bypassPermissions (same as --danger-level 3)
  --resume                 Resume from --log-file (re-runs unfinished tool calls)
  --resume <uuid>          Continue a stored session with a new goal
  --continue               Continue the most recent session of this directory
  --session-id <uuid>      Create the session under this id (default: a random UUID)
  --mock                   Explicitly run the scripted demo without a model

Model:
  --model-config <path>    Explicit model config file
                           Also: MODEL_HUB_URL + MODEL_HUB_TOKEN, or
                           MODEL_HUB_BASE_URL + MODEL_HUB_API_KEY + MODEL_NAME
  --model <alias|model>    Override the configured model
  --fallback-models <list> Comma-separated fallback chain for transient failures

Output:
  --output-format <fmt>    text (default) | json; --json is an alias for json
  --json                   Machine-readable result on stdout
  --progress               Tool progress on stderr
  --verbose                Progress plus tool settle details on stderr
  --quiet                  Suppress the stderr turn summary

Context and improvement:
  --prompt-file <path>     Versioned prompt JSON (default: .auriga/prompt.json)
  --memory-file <path>     Semantic memory JSONL (default: .auriga/memory.jsonl)
  --no-memory              Skip the memory file (no prompt index, no read_memory)
  --skills <dirs>          Comma-separated skill directories (plus .agents/skills)
  --append-system-prompt TEXT  Host instructions appended above the tool list
  --verify <command>       Run after each write_file, feed result back (lint/test)
  --compress <n>           Compress context after n messages
  --repo-map               Inject a relevance-ranked repository symbol map (default on)
  --no-repo-map            Disable the repository symbol map for this run
  --repo-map-tokens <n>    Repo map token ceiling (default: 2048)
  --repo-map-symbols <n>   Repo map symbol ceiling (default: 250)
  --lsp                    Feed post-edit LSP diagnostics back (default on; needs typescript-language-server)
  --no-lsp                 Disable post-edit LSP diagnostics for this run
  --lsp-config <path>      Extra LSP servers JSON (implies --lsp)
  --plan                   Draft a structured plan in read-only mode
  --context-window <n>     Model context window in tokens (enables request budget)
  --no-budget              Disable the pre-request token budget
  --backend <kind>         Execution backend: local | sandbox (default: local)
  --sandbox <mode>         Run shell in a workspace sandbox: off | workspace | strict
                           (default: off; sandbox-exec on macOS, bubblewrap on Linux;
                           --backend sandbox is equivalent to --sandbox workspace;
                           explicit sandbox/workspace/strict exits 2 when no wrapper is
                           available (never falls back); in eval/improve, the default
                           (no flags) falls back to local on hosts without a wrapper
                           and records settings.sandboxFallback=true, while local itself is
                           NOT an OS filesystem sandbox for shell child processes)
  --sandbox-network        Allow network inside the sandbox (default: denied)
  --sandbox-loopback       With network denied, allow localhost bind/inbound/outbound
  --sandbox-read-isolation Deny host reads except workspace/runtime/system allowlist
  --mcp-config <files>     Comma-separated MCP server config JSON files
  --mcp-sampling           Allow MCP servers to call the session model via sampling/createMessage
                           (opt-in; default off; at most 16 sampling calls per session)
  --log-file <path>        Event log JSONL (default: ~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl)
  --improve                Run the self-improvement loop (needs --log-file)
                           A/B cases run as child processes: --eval-repo,
                           --eval-link, --eval-timeout, --eval-retries and
                           --eval-runs apply here too; logs in --log-dir
                           (default: .auriga/improve-logs)
  --eval-set <path>        Eval cases for --improve (JSON set or real-eval directory)
  --strategy <path>        Strategy JSON for --improve
  --improve-proposal <kind> Proposal generator for --improve: prompt | strategy (default: prompt)
  --improve-pipeline <path> Custom improvement pipeline JS module (default export object/factory)
  --pipeline-file <path>   Versioned pipeline selection JSON (default: .auriga/pipeline.json)
  --strategy-rollback <v>  Restore --strategy <path> to an earlier version (saves as a new version)
  --pipeline-rollback <v>  Restore --pipeline-file to an earlier version (saves as a new version)
  --improve-budget-runs <n>    Max eval runs per A/B side (default: 20)
  --improve-budget-turns <n>   Max turns in one run (default: 50)
  --improve-budget-time <ms>   Max accumulated wall clock per side (default: 300000)
  --improve-budget-tokens <n>  Max accumulated tokens per side (reported usage only)
  --dream                  Review run logs into semantic memory (propose → adopt)
  --log-dir <dir>          Batch logs for --dream --out
  --out <dir>              Dream proposal output, or checkpoint restore destination
  --apply <dir>            Adopt a proposal directory (snapshot, gate, merge)
  --memory-rollback <snap> Replace the memory store with a snapshot (path or filename)

Eval (runs each case against a real model, reports pass rate + cost):
  --eval <path>            Eval set JSON or real-eval directory to run
  --eval-repo <path>       Run each case in an isolated snapshot of this repo (default: cwd for real dir)
  --eval-link <dirs>       Comma-separated dependency dirs copied into each workspace
  --eval-timeout <ms>      Per-case wall-clock cap; overrides case.json timeout when set (default: 600000)
  --eval-retries <n>       Extra attempts for retryable run errors (default: 0)
  --eval-runs <n>          Sample each case n times and report the spread (default: 1)
  --eval-out <path>        Also write the JSON report to a file
  --eval-compare <path>    Judge the run against a saved report (verdict, per-case deltas)
  --eval-history <path>    Append this run to the regression history index (JSONL)
  --eval-memory-ab <dir>   Run a memory A/B set (with vs without memory, misuse rate)

Help:
  -h, --help               Show this help
  --version                Print version

Doctor:
  doctor                   Check Node, model config and session dir; exits 1 if a check fails

Stats:
  stats                    Aggregate sessions in ~/.auriga/sessions
  --since <window>         Only sessions newer than 7d / 24h / 30m / YYYY-MM-DD
  --json                   Machine-readable StatsReport (version 1)

Trace and log integrity:
  trace <session>          Timeline of one session (id, "last", or a log file)
                           with the first problem of the run called out
  trace --json             TraceReport (version 1) for tools and scripts
  sessions verify [<t>]    Recompute session log hash chains; one target, or all
                           stored sessions; exits 1 when a log was cut or edited
  sessions search <query>  Search stored sessions; --failure permission|tool|model|
                           verify|budget|termination|any; --project <dir>;
                           --since <window>; exits 0, prints session:line and snippet
  sessions tree [<t>]      Parent-child fork tree with integrity status and the
                           current branch marked; --project <dir>
  sessions fork <t>        New branch from a session through --at <line> (1-based
                           source line, default all events); original untouched
  --at <line>              1-based source line for "sessions fork"
  history [<file>]         Trend table over the eval history index
                           (default .auriga/eval-history.jsonl)
  regression [<manifest>]  Run the fixed regression set (default
                           evals/regression.json), record history and judge
                           each suite against its previous entry

Auth:
  auth login               Browser login through model-hub (loopback + PKCE);
                           writes ~/.auriga/identity.json (0600)

Examples:
  auriga "inspect this repo and write a marker file"
  auriga -p --json "summarize the failing tests"
  auriga --improve --log-file .auriga/runs/failed.jsonl
  auriga --improve --log-file failed.jsonl --eval-set evals/hard.json --eval-repo . --eval-runs 3
  auriga --dream --log-dir .auriga/runs --out .auriga/dream-2026-12-08
  auriga --dream --apply .auriga/dream-2026-12-08
  auriga --eval evals/auriga-hard.json --eval-repo . --eval-link node_modules \
    --eval-timeout 1800000 --eval-retries 1
  auriga --eval evals/hard.json --eval-out .auriga/baseline.json
  auriga trace last
  auriga sessions verify
  auriga --eval evals/hard.json --eval-compare .auriga/baseline.json
  auriga --eval evals/hard.json --eval-runs 5 --eval-out .auriga/baseline.json

Docs: README.md  ·  Exit 0 success, 1 run did not finish normally, 2 invalid usage or configuration.
`;
}

function printHelp(toError = false): void {
  const text = helpText();
  if (toError) process.stderr.write(text);
  else process.stdout.write(text);
}

function modelSetupHint(): string {
  return [
    "configure one of:",
    "  MODEL_HUB_URL + MODEL_HUB_TOKEN",
    "  MODEL_HUB_BASE_URL + MODEL_HUB_API_KEY + MODEL_NAME",
    "  --model-config PATH, or ~/.auriga/model.json",
    "Example: MODEL_HUB_URL=http://127.0.0.1:8791 MODEL_HUB_TOKEN=<project-token> auriga -p \"<goal>\"",
    "Docs: docs/iteration/2026-12-01.md",
  ].join("\n");
}

function permissionHint(error: string, dangerLevel: DangerLevel): string | null {
  if (!/danger level|denied by permission/i.test(error)) return null;
  const required = error.match(/requires danger level (\d)/)?.[1];
  const target = required ?? String(Math.min(3, dangerLevel + 1));
  return `[permission] current maximum is D${dangerLevel}. To allow this tool, rerun with --danger-level ${target}; review the tool's side effects first.`;
}

/** Scripted demo used when no model env is configured (mock-first M1). */
function demoScript(): Message[] {
  return [
    { role: "assistant", content: "Inspecting the working directory.", toolCalls: [{ id: "1", name: "run_shell", arguments: { command: "pwd && ls -la" } }] },
    { role: "assistant", content: "Writing a marker file to prove edits work.", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "auriga-demo.txt", content: "created by auriga\n" } }] },
    { role: "assistant", content: "Verifying node is available.", toolCalls: [{ id: "3", name: "run_shell", arguments: { command: "node --version" } }] },
    { role: "assistant", content: "Done." },
  ];
}

function modelSource(args: CliArgs): ModelResolution {
  // `--mock` explicitly asks for the scripted demo ("Explicitly run the scripted
  // demo without a model"): it must not silently fall through to a real
  // ~/.auriga/model.json or env credential and spend real tokens.
  if (args.mock) return { kind: "mock" };
  let resolved = resolveModel(args.modelConfig !== undefined ? { explicitPath: args.modelConfig } : {});
  // Rewriting the model of a scripted demo would only lie about which model
  // answered, so a run without real credentials is refused (design §9.4).
  if ((args.model !== undefined || args.fallbackModels !== undefined) && resolved.kind === "mock") {
    throw new Error(
      args.model !== undefined
        ? "--model needs a real model configuration"
        : "--fallback-models needs a real model configuration",
    );
  }
  if (args.model !== undefined && resolved.kind !== "mock") resolved = { ...resolved, model: args.model };
  if (args.fallbackModels !== undefined && resolved.kind !== "mock") {
    resolved = { ...resolved, fallbackModels: args.fallbackModels };
  }
  return resolved;
}

/** One concrete adapter for a hub or direct source; no fallback wrapper yet. */
interface AdapterOverrides {
  baseUrl?: string;
  apiKey?: string;
  requestTimeoutMs?: number;
  firstResponseTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
}

function singleAdapterFor(
  resolved: Exclude<ModelResolution, { kind: "mock" }>,
  model?: string,
  overrides: AdapterOverrides = {},
): ModelAdapter {
  const requestTimeoutMs = overrides.requestTimeoutMs ?? resolved.requestTimeoutMs;
  const firstResponseTimeoutMs = overrides.firstResponseTimeoutMs ?? resolved.firstResponseTimeoutMs;
  const streamIdleTimeoutMs = overrides.streamIdleTimeoutMs ?? resolved.streamIdleTimeoutMs;
  if (overrides.baseUrl !== undefined && overrides.apiKey !== undefined) {
    return new OpenAIAdapter({
      baseUrl: overrides.baseUrl,
      apiKey: overrides.apiKey,
      model: model ?? (resolved.kind === "openai" ? resolved.model : ""),
      ...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
      ...(firstResponseTimeoutMs !== undefined ? { firstResponseTimeoutMs } : {}),
      ...(streamIdleTimeoutMs !== undefined ? { streamIdleTimeoutMs } : {}),
    });
  }
  if (resolved.kind === "hub") {
    const kitConfig: ModelKitConfig = { hubUrl: resolved.hubUrl, hubToken: resolved.hubToken };
    if (model !== undefined) kitConfig.model = model;
    if (requestTimeoutMs !== undefined) kitConfig.requestTimeoutMs = requestTimeoutMs;
    if (firstResponseTimeoutMs !== undefined) kitConfig.firstResponseTimeoutMs = firstResponseTimeoutMs;
    if (streamIdleTimeoutMs !== undefined) kitConfig.streamIdleTimeoutMs = streamIdleTimeoutMs;
    const feature = process.env.AURIGA_USAGE_FEATURE?.trim();
    if (feature) kitConfig.feature = feature;
    // Same entry style as the feature label: one env var per field, read once
    // per session. The ids are the only way the cost board can attribute this
    // session's spend to a task/position/department instead of the project.
    const dimensions = usageDimensionsFromEnv(process.env);
    if (dimensions) kitConfig.usageDimensions = dimensions;
    // The kit swallows report failures by design so billing never breaks a run.
    // Without an observer the swallow is total: a wrong feature label or a
    // revoked token would drop a whole session's accounting with no trace,
    // which is exactly how loom ran for two rounds reporting nothing.
    kitConfig.onUsageReportError = reason => {
      const status = /HTTP (\d{3})/.exec(reason)?.[1];
      const rejected = status !== undefined && status.startsWith("4");
      process.stderr.write(
        `[auriga] ${rejected ? "usage report REJECTED" : "usage report failed"}: ${reason}\n`,
      );
    };
    return new ModelKitAdapter(kitConfig);
  }

  return new OpenAIAdapter({
    baseUrl: overrides.baseUrl ?? resolved.baseUrl,
    apiKey: overrides.apiKey ?? resolved.apiKey,
    model: model ?? resolved.model,
    ...(requestTimeoutMs !== undefined ? { requestTimeoutMs } : {}),
    ...(firstResponseTimeoutMs !== undefined ? { firstResponseTimeoutMs } : {}),
    ...(streamIdleTimeoutMs !== undefined ? { streamIdleTimeoutMs } : {}),
  });
}

/** One adapter for one session; `value` overrides the configured model. */
function adapterFor(resolved: ModelResolution, value?: string): ModelAdapter {
  if (resolved.kind === "mock") return new MockAdapter(demoScript());
  const primaryModel = value ?? resolved.model;
  const fallbacks: FallbackModelSpec[] = [];
  const seen = new Set<string>();
  for (const spec of resolved.fallbackModels ?? []) {
    const key = typeof spec === "string" ? `s:${spec}` : `o:${JSON.stringify(spec)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (typeof spec === "string") {
      if (spec === primaryModel) continue;
      fallbacks.push(spec);
    } else if (spec.baseUrl === undefined && spec.apiKey === undefined && spec.model === primaryModel) {
      continue;
    } else {
      fallbacks.push(spec);
    }
  }
  if (fallbacks.length === 0) return singleAdapterFor(resolved, primaryModel);
  return new FallbackModelAdapter({
    targets: [
      {
        label: primaryModel ?? "primary",
        create: () => singleAdapterFor(resolved, primaryModel),
      },
      ...fallbacks.map((spec) => ({
        label: typeof spec === "string" ? spec : spec.model,
        create: () =>
          typeof spec === "string"
            ? singleAdapterFor(resolved, spec)
            : singleAdapterFor(resolved, spec.model, {
                ...(spec.baseUrl !== undefined ? { baseUrl: spec.baseUrl } : {}),
                ...(spec.apiKey !== undefined ? { apiKey: spec.apiKey } : {}),
                ...(spec.requestTimeoutMs !== undefined ? { requestTimeoutMs: spec.requestTimeoutMs } : {}),
                ...(spec.firstResponseTimeoutMs !== undefined ? { firstResponseTimeoutMs: spec.firstResponseTimeoutMs } : {}),
                ...(spec.streamIdleTimeoutMs !== undefined ? { streamIdleTimeoutMs: spec.streamIdleTimeoutMs } : {}),
              }),
      })),
    ],
  });
}

/**
 * The `model` config option an ACP session offers (design §7.9): the hub
 * catalog when it answers, the configured model alone when it does not.
 */
function modelCatalog(resolved: ModelResolution): ModelCatalog {
  const only = (value: string): { current: string; options: ModelOption[] } => ({
    current: value,
    options: [{ value, name: value }],
  });

  if (resolved.kind === "hub") {
    const base: ModelKitConfig = {
      hubUrl: resolved.hubUrl,
      hubToken: resolved.hubToken,
      ...(resolved.model !== undefined ? { model: resolved.model } : {}),
    };
    return {
      load: async () => {
        try {
          // Resolution and listing come from one cached catalog, so the option
          // list and what a session can actually resolve never disagree.
          return (await listHubModels(base)) ?? only(resolved.model ?? "default");
        } catch {
          return only(resolved.model ?? "default");
        }
      },
      make: (value) => adapterFor(resolved, value),
    };
  }

  if (resolved.kind === "openai") {
    return { load: async () => only(resolved.model), make: (value) => adapterFor(resolved, value) };
  }

  return { load: async () => only("mock"), make: () => adapterFor(resolved) };
}

/**
 * One side of the A/B as a prompt file a child process can load. The file stays
 * next to the side's logs, so what was evaluated is still readable after the
 * verdict.
 */
function variantPromptPath(dir: string, name: string, systemPrompt: string): string {
  return writePromptVariant(join(dir, `${name}.json`), systemPrompt);
}

/**
 * Interactive mode: feed lines into a steering queue that the loop drains
 * mid-run, and use any leftover lines as the next follow-up goal. EOF or
 * "exit"/"quit" stops once the queue is empty.
 */
interface InteractiveOptions {
  usingMock: boolean;
  cwd: string;
  /** The ceiling the session started with; `/danger` moves it. */
  dangerLevel: DangerLevel;
  resolved: ModelResolution;
  permission: Permission;
  /** The session the next goal will land in; changes after `/new`. */
  sessionId: () => string | undefined;
  /** Start a fresh session log and return its id. */
  newSession: () => string;
  planController: PlanController;
  checkpointStore: CheckpointStore;
  /** Shared catalog so `/skill:name` can hot-reload definitions from disk. */
  skills: SkillCatalog;
}

async function runInteractive(initialGoal: string, deps: LoopDeps, options: InteractiveOptions): Promise<void> {
  const { cwd, permission } = options;
  const steering: Message[] = [];
  const interactive = Boolean(process.stdin.isTTY);
  const theme = themeForStream(process.stdout);
  const { style, symbols } = theme;
  const out = new TerminalWriter(process.stdout, theme, { interactive });
  // `--progress` already narrates to stderr; keep that contract alive here too.
  const upstreamToolStart = deps.onToolStart;
  const upstreamToolSettle = deps.onToolSettle;
  const historyFile = join(homedir(), ".auriga", "history");
  let history: string[] = [];
  try {
    history = readFileSync(historyFile, "utf8").split("\n").filter(Boolean).slice(-200).reverse();
  } catch {
    history = [];
  }
  let currentModel = options.resolved.kind === "mock" ? "mock" : options.resolved.model ?? "default";
  const catalog = modelCatalog(options.resolved);
  let modelValues: string[] = [currentModel];
  let modelLoadedAt = 0;
  let modelRefresh: Promise<string[]> | undefined;
  const rememberModels = (values: readonly string[]): void => {
    modelValues = [...new Set(values.filter((value) => value.length > 0))];
    modelLoadedAt = Date.now();
  };
  const refreshModels = (): Promise<string[]> => {
    if (modelLoadedAt > 0 && Date.now() - modelLoadedAt < 30_000) return Promise.resolve(modelValues);
    if (modelRefresh === undefined) {
      modelRefresh = catalog
        .load()
        .then((list) => {
          rememberModels(list.options.map((option) => option.value));
          return modelValues;
        })
        .catch(() => modelValues)
        .finally(() => {
          modelRefresh = undefined;
        });
    }
    return modelRefresh;
  };
  void refreshModels();

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: interactive,
    history,
    historySize: 200,
    completer: (line: string, callback: (err: Error | null, result: [string[], string]) => void): void => {
      const typed = line.trimStart();
      const skillNames = options.skills.list().map((skill) => skill.name);
      const skillToken = completeSkillToken(typed, skillNames);
      if (skillToken) {
        callback(null, [skillToken.hits, skillToken.replace]);
        return;
      }
      if (typed.startsWith("/model ")) {
        // Answer with the cached aliases now; a stale cache refreshes in the
        // background so Tab never waits on a slow hub round trip.
        const result = completeCommandArg(typed, "/model", modelValues);
        void refreshModels();
        callback(null, result ? [result.hits, result.replace] : [[], typed]);
        return;
      }
      const skillArg = completeCommandArg(typed, "/skill", skillNames);
      if (skillArg) {
        callback(null, [skillArg.hits, skillArg.replace]);
        return;
      }
      if (typed.startsWith("/") && !typed.includes(" ")) {
        callback(null, [completeSlash(typed), typed]);
        return;
      }
      // `@` completes a workspace path wherever it appears in the goal.
      if (atToken(line) !== null) {
        const at = completeAt(line, cwd);
        if (at) {
          callback(null, [at.hits, at.replace]);
          return;
        }
      }
      callback(null, [[], line]);
    },
  });
  // Node readline only calls the completer on Tab (twice for a full list).
  // Show the command menu as soon as the line becomes exactly "/" on a TTY,
  // using the same internal hook Tab uses; guarded for Node versions without it.
  const showSlashMenu = (): void => {
    if (!interactive || rl.line !== "/" || rl.cursor !== 1) return;
    const tabComplete = (rl as unknown as { _tabComplete?: (last: boolean) => void })._tabComplete;
    if (typeof tabComplete === "function") tabComplete.call(rl, true);
  };
  const onSlashKeypress = (str: string | undefined): void => {
    if (str === "/" && rl.line === "/" && rl.cursor === 1) setImmediate(showSlashMenu);
  };
  if (interactive) process.stdin.on("keypress", onSlashKeypress);
  if (options.usingMock) out.note("no model configured — running the scripted demo");
  out.note("type to steer mid-run · a line after completion is the next goal · /help · /exit to quit");
  out.note("end a line with \\ for multi-line · Ctrl+C twice stops a running turn");

  if (interactive && permission instanceof InteractivePermission) {
    permission.setAsker(
      ({ reason }) =>
        new Promise((resolve) => {
          out.stopSpinner();
          out.line();
          // The card above already named the tool and its argument; repeating
          // them here would only push the question off the screen.
          out.line(`${style.yellow("?")} allow this call?  ${style.dim(reason)}`);
          out.write(
            `${style.dim("[y]")} allow once  ${style.dim("[a]")} always this session  ${style.dim("[n]")} no  ${style.dim("›")} `,
          );
          pendingAsk = (answer) => {
            const first = answer.trim().toLowerCase().charAt(0);
            resolve(first === "y" ? "yes" : first === "a" ? "always" : "no");
          };
        }),
    );
  }

  let exiting = false;
  let sigints = 0;
  let lastStatus = "";
  let pendingLines: string[] = [];
  let activeAbort: AbortController | null = null;
  // A permission question borrows the next line instead of letting it steer.
  let pendingAsk: ((answer: string) => void) | undefined;
  // A single dim line about the session, printed only when it says something
  // new: a status bar that never changes is just noise between turns.
  const statusNow = () => {
    const home = homedir();
    const place = cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;
    const bits = [currentModel, place, `D${levelControl?.ceiling ?? maxDanger}`];
    if (options.planController.mode === "plan") bits.push("PLAN");
    if (totals.goals > 0) bits.push(`${tokens(totals.total)} tokens`);
    return style.dim(bits.join(" · "));
  };
  const showPrompt = (continuation = false) => {
    if (!interactive) return;
    out.stopSpinner();
    out.line();
    if (!continuation) {
      const status = statusNow();
      if (status !== lastStatus) {
        out.line(status);
        lastStatus = status;
      }
    }
    out.write(continuation ? `${style.dim("...")} ` : `${style.dim("auriga")} ${style.cyan("›")} `);
  };
  const remember = (text: string) => {
    try {
      mkdirSync(join(homedir(), ".auriga"), { recursive: true });
      appendFileSync(historyFile, `${text}\n`);
    } catch {
      // History is best-effort; a read-only home must not break the run.
    }
  };
  let maxDanger = options.dangerLevel;
  const totals = { prompt: 0, completion: 0, total: 0, goals: 0 };
  const tokens = (count: number) => count.toLocaleString("en-US");

  const showCost = () => {
    if (totals.goals === 0) return out.note("no tokens used yet in this terminal");
    out.note(
      `${tokens(totals.prompt)} in · ${tokens(totals.completion)} out · ${tokens(totals.total)} total · ${totals.goals} goal(s)`,
    );
  };

  // The live ceiling owner: a plain level policy, or the interactive wrapper
  // around one. Anything else is not level-based and `/danger` cannot move it.
  const levelControl =
    permission instanceof InteractivePermission
      ? permission
      : permission instanceof DangerLevelPermission
        ? permission
        : undefined;

  const showStatus = () => {
    const rows: Array<[string, string]> = [
      ["model", currentModel],
      ["cwd", cwd],
      ["danger", `D${levelControl?.ceiling ?? maxDanger}`],
      ["mode", options.planController.mode],
      ["plan", options.planController.current?.id ?? "(none)"],
      ["session", options.sessionId() ?? "(none)"],
      ["tokens", totals.goals === 0 ? "none yet" : `${tokens(totals.total)} total · ${totals.goals} goal(s)`],
    ];
    if (permission instanceof InteractivePermission && permission.alwaysAllowed.length > 0) {
      rows.push(["allowed", `${permission.alwaysAllowed.join(", ")} (this session)`]);
    }
    const width = Math.max(...rows.map(([label]) => label.length));
    for (const [label, value] of rows) out.note(`${style.dim(label.padEnd(width))}  ${value}`);
  };

  const listModels = async () => {
    const list = await catalog.load();
    rememberModels(list.options.map((option) => option.value));
    const width = Math.max(...list.options.map((option) => option.value.length));
    for (const option of list.options) {
      const mark = option.value === list.current ? style.cyan("*") : " ";
      const label = option.value === list.current ? style.bold(option.value) : option.value;
      out.note(`${mark} ${label.padEnd(width)}  ${style.dim(option.name)}`);
    }
  };

  const runCommand = async (name: string, args: string[]) => {
    out.stopSpinner();
    if (name === "/exit" || name === "/quit") {
      exiting = true;
      rl.close();
      return;
    }
    if (name === "/help") {
      out.line();
      out.line(formatCommands(theme));
      out.note("Up/Down recalls history · end a line with \\ for multi-line · Ctrl+C twice stops a running turn");
      showPrompt();
      return;
    }
    if (name === "/clear") {
      out.clearScreen();
      showPrompt();
      return;
    }
    if (name === "/new") {
      const id = options.newSession();
      out.note(`new session ${id}`);
      showPrompt();
      return;
    }
    if (name === "/model") {
      const alias = args[0];
      if (alias === undefined) {
        await listModels();
        showPrompt();
        return;
      }
      const list = await catalog.load();
      rememberModels(list.options.map((option) => option.value));
      if (!list.options.some((option) => option.value === alias)) {
        out.note(`no model "${alias}" in the catalog; use /model to list them`);
        showPrompt();
        return;
      }
      deps.model = catalog.make(alias);
      currentModel = alias;
      out.note(`model is now ${alias}`);
      showPrompt();
      return;
    }
    if (name === "/cost") {
      showCost();
      showPrompt();
      return;
    }
    if (name === "/status") {
      showStatus();
      showPrompt();
      return;
    }
    if (name === "/danger") {
      const next = Number(args[0]);
      if (!Number.isInteger(next) || next < 0 || next > 3) {
        out.note("usage: /danger <0-3>");
        showPrompt();
        return;
      }
      if (levelControl) {
        levelControl.setMaxLevel(next as DangerLevel);
        maxDanger = next as DangerLevel;
        out.note(`danger ceiling is now D${next}`);
      } else {
        out.note("this session's permissions are not level-based; /danger has no effect");
      }
      showPrompt();
      return;
    }
    if (name === "/plan") {
      options.planController.mode = "plan";
      out.note("plan mode on — read/search only; use update_plan, then /approve");
      showPrompt();
      return;
    }
    if (name === "/approve") {
      const current = options.planController.current;
      if (!current) {
        out.note("no draft plan to approve");
        showPrompt();
        return;
      }
      try {
        const approved = await options.planController.store.approve(current.id);
        options.planController.current = approved;
        options.planController.mode = "execute";
        out.note(`approved ${approved.id}; execute with: auriga plan execute ${approved.id}`);
      } catch (err) {
        out.note(err instanceof Error ? err.message : String(err));
      }
      showPrompt();
      return;
    }
    if (name === "/plan-status") {
      out.note(options.planController.current ? planSummary(options.planController.current) : "no plan in this session");
      showPrompt();
      return;
    }
    if (name === "/checkpoint") {
      try {
        const checkpoint = await options.checkpointStore.create(options.planController.current);
        out.note(`checkpoint ${checkpoint.id}: ${checkpoint.files.length} file(s)`);
      } catch (err) {
        out.note(err instanceof Error ? err.message : String(err));
      }
      showPrompt();
      return;
    }
    if (name === "/skill") {
      const reloaded = await options.skills.reload();
      for (const failure of reloaded.failures) out.note(`skill load failed: ${failure.dir} — ${failure.error}`);
      const skillName = args[0];
      if (skillName === undefined) {
        const list = options.skills.list();
        if (list.length === 0) out.note("no skills loaded");
        for (const skill of list) {
          const meta = [
            skill.version !== undefined ? `v${skill.version}` : "",
            skill.source !== undefined ? `source ${skill.source}` : "",
            skill.permissions !== undefined && skill.permissions.length > 0 ? `permissions ${skill.permissions.join(", ")}` : "",
          ].filter(Boolean);
          out.note(`${skill.name}${meta.length > 0 ? ` (${meta.join(", ")})` : ""}: ${skill.description}`);
        }
        showPrompt();
        return;
      }
      const skill = options.skills.get(skillName);
      if (!skill) {
        const available = options.skills.list().map((candidate) => candidate.name).join(", ") || "(none)";
        out.note(`unknown skill: ${skillName}; available: ${available}`);
        showPrompt();
        return;
      }
      const input = args.slice(1).join(" ");
      out.note(`invoking skill ${skill.name}${skill.version !== undefined ? ` v${skill.version}` : ""}`);
      steering.push({ role: "user", content: renderSkillInvocation(skill, input) });
      return;
    }
    out.note(`unknown command ${name} — /help lists them`);
    if (findCommand(name) === undefined) out.note("a line starting with / is a command; drop the slash to send it as text");
    showPrompt();
  };

  const handleInput = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    const command = parseSlash(text);
    if (command) {
      void runCommand(command.name, command.args).catch((err: unknown) => {
        out.note(err instanceof Error ? err.message : String(err));
        showPrompt();
      });
      return;
    }
    remember(text);
    steering.push({ role: "user", content: text });
  };

  rl.on("SIGINT", () => {
    if (activeAbort) {
      if (sigints++ === 0) {
        out.stopSpinner();
        out.note("press Ctrl+C again to stop the current run");
        return;
      }
      activeAbort.abort();
      out.stopSpinner();
      out.note("stopping current run…");
      return;
    }
    if (sigints++ === 0) {
      out.stopSpinner();
      out.note("press Ctrl+C again to quit");
      showPrompt();
      return;
    }
    exiting = true;
    rl.close();
  });
  rl.on("line", (line) => {
    sigints = 0;
    if (pendingAsk) {
      const answer = pendingAsk;
      pendingAsk = undefined;
      answer(line);
      return;
    }
    const next = appendInputLine(pendingLines, line);
    if (!next.submit) {
      pendingLines = next.lines;
      showPrompt(true);
      return;
    }
    const text = composedText(next.lines);
    pendingLines = [];
    if (!text) return;
    handleInput(text);
  });
  rl.on("close", () => {
    if (interactive) process.stdin.removeListener("keypress", onSlashKeypress);
    exiting = true;
    // Nobody is left to answer: a pending question becomes a refusal.
    if (pendingAsk) {
      const answer = pendingAsk;
      pendingAsk = undefined;
      answer("n");
    }
  });

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  try {
    let goal: string | undefined = initialGoal;
    showPrompt();
    while (true) {
      while (!goal && steering.length === 0 && !exiting) await sleep(30);
      if (!goal && steering.length === 0) break;
      if (!goal) goal = steering.splice(0).map((m) => m.content).join("\n");

      // Model text is rendered a whole line at a time, so a half-written `**bo`
      // never reaches the screen as markup. One TextRun per message: the deltas
      // arrive mid-word and mid-fence, so the buffered state has to survive them.
      const textRun = new TextRun(theme);
      let sawText = false;
      const pendingTools = new Map<string, { startedAt: number; before?: string }>();
      const endText = () => {
        const rest = textRun.end();
        if (rest !== "") out.line(rest);
      };
      const startText = () => {
        out.stopSpinner();
        if (textRun.begin()) out.write(`${style.dim(symbols.bullet)} `);
      };
      // A diff or an output body reads as part of the card above it.
      const inGutter = (text: string) =>
        text
          .split("\n")
          .map((line) => `  ${style.dim(symbols.gutter)} ${line}`)
          .join("\n");

      const startedAt = Date.now();
      const controller = new AbortController();
      activeAbort = controller;
      out.startSpinner("thinking");
      try {
        const result = await runAgentLoop(goal, {
          ...deps,
          signal: controller.signal,
          getSteeringMessages: async () => steering.splice(0),
          onDelta: (text) => {
            sawText = true;
            startText();
            out.write(textRun.push(text));
          },
          onToolStart: (call) => {
            endText();
            out.stopSpinner();
            const path = typeof call.arguments.path === "string" ? call.arguments.path : undefined;
            const before =
              editsOneFile(call.name) && path !== undefined ? contentForDiff(cwd, path) : undefined;
            pendingTools.set(call.id, before === undefined ? { startedAt: Date.now() } : { startedAt: Date.now(), before });
            out.line(renderToolStart(call, theme));
            upstreamToolStart?.(call);
          },
          onToolSettle: (call, toolResult) => {
            const pending = pendingTools.get(call.id);
            pendingTools.delete(call.id);
            const elapsedMs = pending === undefined ? 0 : Date.now() - pending.startedAt;
            out.line(renderToolSettle(call, toolResult, elapsedMs, theme));
            const path = typeof call.arguments.path === "string" ? call.arguments.path : undefined;
            if (editsOneFile(call.name) && toolResult.ok && pending?.before !== undefined && path !== undefined) {
              const after = contentForDiff(cwd, path);
              if (after !== undefined) {
                const diff = renderDiff(pending.before, after, theme, { context: 2, maxLines: 24 });
                if (diff.text !== "") out.line(inGutter(diff.text));
              }
            } else if (call.name === "run_shell" && toolResult.ok) {
              // A shell's output is what the user asked for; other tools' output
              // is summarised on the result line instead of flooding the session.
              const preview = renderOutputPreview(toolResult.output, theme, 6);
              if (preview !== "") out.line(preview);
            }
            if (!toolResult.ok) {
              const hint = permissionHint(toolResult.error ?? "", maxDanger);
              if (hint) out.note(hint);
            }
            upstreamToolSettle?.(call, toolResult);
            out.startSpinner("thinking");
          },
        });
        out.stopSpinner();
        endText();
        const summary = [result.reason, `${result.turns} turn(s)`, formatElapsed(Date.now() - startedAt)];
        if (result.usage) {
          totals.prompt += result.usage.promptTokens;
          totals.completion += result.usage.completionTokens;
          totals.total += result.usage.totalTokens;
          summary.push(`${tokens(result.usage.totalTokens)} tokens`);
        }
        totals.goals += 1;
        out.line(style.dim(`── ${summary.join(" · ")}`));
        // Text that streamed is already on screen; anything else (a resume, a
        // non-streaming adapter, a failure) still has to be shown once.
        if (!sawText || result.reason !== "completed") {
          const last = result.lastOutput.trim();
          if (last !== "") out.line(result.lastOutput);
        }
        showPrompt();
      } finally {
        out.stopSpinner();
        activeAbort = null;
        sigints = 0;
      }
      goal = undefined;
    }
  } finally {
    rl.close();
  }
}

/** How much of a file is worth reading twice just to draw a diff. */
const DIFF_MAX_BYTES = 256 * 1024;

/** Tools whose success rewrites one file, so the session can show a gutter diff. */
function editsOneFile(name: string): boolean {
  return name === "write_file" || name === "edit_file";
}

/** The file a write is about to replace, or undefined if unavailable. */
function contentForDiff(cwd: string, path: string): string | undefined {
  try {
    const full = resolve(cwd, path);
    if (statSync(full).size > DIFF_MAX_BYTES) return undefined;
    return readFileSync(full, "utf8");
  } catch {
    // A new file, a binary, or a path outside the workspace: no diff to show.
    return undefined;
  }
}

const DEFAULT_IMPROVE_BUDGET: ImprovementBudget = {
  maxRuns: 20,
  maxTurnsPerRun: 50,
  maxTotalElapsedMs: 5 * 60 * 1000,
};

/** Per-side hard budget for the A/B, overridable from the command line. */
function resolveImproveBudget(args: CliArgs): ImprovementBudget {
  return {
    maxRuns: args.improveBudgetRuns ?? DEFAULT_IMPROVE_BUDGET.maxRuns,
    maxTurnsPerRun: args.improveBudgetTurns ?? DEFAULT_IMPROVE_BUDGET.maxTurnsPerRun,
    maxTotalElapsedMs: args.improveBudgetTime ?? DEFAULT_IMPROVE_BUDGET.maxTotalElapsedMs,
    ...(args.improveBudgetTokens !== undefined ? { maxTotalTokens: args.improveBudgetTokens } : {}),
  };
}

/**
 * The improvement loop (ADR-0008 step ②–⑥) on the `--eval` runner: every A/B
 * case runs as a child `auriga -p` process, exactly like `--eval`, so a
 * per-case timeout can kill a runaway run and a repo case works in a real git
 * worktree. Each side gets its own system prompt through `--prompt-file`.
 */
function argsBackendKind(args: CliArgs): "local" | "sandbox" {
  return resolveBackendKind({
    ...(args.backend !== undefined ? { backend: args.backend } : {}),
    ...(args.sandbox !== undefined ? { sandbox: args.sandbox } : {}),
  });
}

/**
 * Resolve the eval-family backend and make the fallback observable: an
 * explicit sandbox request (`--backend sandbox`, `--sandbox workspace` or
 * `--sandbox strict`) that cannot be honoured stops with exit 2 before any
 * model call, and a silent default fallback to local writes the reason to
 * stderr. Returns null when the caller must abort.
 */
function resolveEvalBackend(
  args: CliArgs,
  command: string,
): {
  backend: "local" | "sandbox";
  sandboxReadIsolation?: boolean;
  sandboxLoopback?: boolean;
  sandboxFallback?: boolean;
} | null {
  const choice = evalBackendChoice(args);
  const { backend, sandboxReadIsolation, fallbackReason } = choice;
  const refusal = evalBackendRefusal(choice);
  if (refusal !== undefined) {
    process.stderr.write(`[${command}] ${refusal}\n`);
    process.exitCode = 2;
    return null;
  }
  if (fallbackReason !== undefined) {
    process.stderr.write(`[${command}] sandbox unavailable, falling back to the local backend: ${evalSandboxFallbackNotice(fallbackReason)}\n`);
  }
  return {
    backend,
    ...(backend === "sandbox" && args.sandboxLoopback === true ? { sandboxLoopback: true } : {}),
    ...(sandboxReadIsolation === true ? { sandboxReadIsolation: true } : {}),
    ...(fallbackReason !== undefined ? { sandboxFallback: true } : {}),
  };
}



async function runImproveCommand(args: CliArgs, model: ModelAdapter, usingMock: boolean): Promise<void> {
  const choice = resolveEvalBackend(args, "improve");
  if (choice === null) return;
  const { backend: backendKind, sandboxReadIsolation, sandboxLoopback } = choice;
  if (usingMock) {
    process.stderr.write("--improve requires a real model (MODEL_HUB_URL+MODEL_HUB_TOKEN or MODEL_HUB_BASE_URL+MODEL_HUB_API_KEY+MODEL_NAME): the eval A/B must execute real tool calls.\n");
    process.exitCode = 2;
    return;
  }
  if (!args.logFile) {
    process.stderr.write(
      "--improve requires --log-file PATH (the failed run's event log).\n" +
        "Example: auriga --improve --log-file .auriga/runs/failed.jsonl --prompt-file .auriga/prompt.json\n" +
        "Docs: docs/iteration/2026-12-01.md\n",
    );
    process.exitCode = 2;
    return;
  }
  // The gate is a person (ADR-0008). Without a terminal to answer in, the loop
  // would spend the whole A/B budget and then die on the closed prompt, so
  // refuse before the first model call instead. Checked after the budget
  // review: a plan that cannot fit is worth reporting even without a terminal.
  const prompt = loadPromptFile(args.promptFile);
  let pipelineSelection;
  try {
    pipelineSelection = loadPipelineFile(args.pipelineFile);
  } catch (err) {
    process.stderr.write(`[improve] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  // An explicit --improve-pipeline overrides the persisted selection for this
  // run only; otherwise the latest approved kind="pipeline" proposal applies.
  const activePipelinePath = args.improvePipeline ?? pipelineSelection.current();
  let customPipeline: ImprovementPipeline | undefined;
  if (activePipelinePath !== undefined) {
    try {
      customPipeline = await loadImprovementPipeline(activePipelinePath, args.cwd ?? process.cwd());
    } catch (err) {
      process.stderr.write(`[improve] ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 2;
      return;
    }
  }
  // A real-eval directory needs the repo it checks out from; a JSON set does not.
  const isRealDir = args.evalSet !== undefined && existsSync(args.evalSet) && statSync(args.evalSet).isDirectory();
  const cases = args.evalSet === undefined
    ? getBaselineEvalSet()
    : isRealDir
      ? loadRealEvalSet(args.evalSet, args.evalRepo ?? process.cwd())
      : loadEvalSet(args.evalSet);
  const strategy = args.strategy ? loadStrategyFile(args.strategy) : new VersionedStrategy(DEFAULT_IMPROVEMENT_STRATEGY);

  // Review the budget before the first model call: an A/B that cannot fit is
  // refused now, not after the proposal and half a side have already been paid.
  const budget = resolveImproveBudget(args);
  const samples = args.evalRuns ?? 1;
  const suiteCaseTimeoutMs = resolveEvalCaseTimeout(args.evalTimeout);
  const worstCaseMs = cases.reduce((sum, c) => sum + (args.evalTimeout ?? c.timeoutMs ?? suiteCaseTimeoutMs), 0) * samples;
  const planProblems = reviewBudgetPlan(budget, {
    runs: cases.length * samples,
    childMaxTurns: args.maxTurns,
    worstCaseMs,
  });
  const blocking = planProblems.filter((p) => p.blocking);
  if (blocking.length > 0) {
    for (const problem of blocking) process.stderr.write(`[improve] budget too small: ${problem.message}\n`);
    process.stderr.write("[improve] nothing was spent; no proposal was generated and the prompt is unchanged.\n");
    process.exitCode = 2;
    return;
  }
  for (const problem of planProblems) process.stderr.write(`[improve] budget warning: ${problem.message}\n`);
  process.stderr.write(
    `[improve] budget per side: runs ${budget.maxRuns}, turns/run ${budget.maxTurnsPerRun}, time ${budget.maxTotalElapsedMs}ms` +
      `${budget.maxTotalTokens !== undefined ? `, tokens ${budget.maxTotalTokens}` : ""}; ` +
      `plan: ${cases.length} cases × ${samples} sample(s) = ${cases.length * samples} runs\n`,
  );

  if (!process.stdin.isTTY) {
    process.stderr.write(
      "--improve needs an interactive terminal: a person approves the proposal after the A/B.\n" +
        "For an unattended run use --eval, which reports pass rate and cost and applies nothing.\n",
    );
    process.exitCode = 2;
    return;
  }

  // Absolute: every child runs with -C <its own workspace>, so a relative log
  // dir would make each child write its event log somewhere else than the place
  // this process reads it back from.
  const logDir = resolve(args.logDir ?? join(args.cwd ?? process.cwd(), ".auriga", "improve-logs"));
  const variantDir = join(logDir, "prompts");

  // The pipeline builds its runs in order — baseline first, then candidate — and
  // awaits each side before starting the next, so the side recorded here is the
  // one every progress line below belongs to.
  let side = "baseline";
  let variants = 0;
  const makeRun = (systemPrompt: string): RunCase => {
    variants += 1;
    side = variants === 1 ? "baseline" : "candidate";
    const promptPath = variantPromptPath(variantDir, `${side}-${variants}`, systemPrompt);
    return buildEvalRun({
      // This module *is* the built CLI entry, so the child runs the same file.
      cliEntry: fileURLToPath(new URL("./cli.js", import.meta.url)),
      logDir,
      maxTurns: args.maxTurns,
      // Eval workspaces are disposable worktrees; the default stays D3 so a
      // case can run the tests it is graded by. The release-prep D1 default is
      // for interactive use, not the harness.
      dangerLevel: resolveDangerLevel(args.dangerLevel ?? 3),
      ...(args.maxOutputTokens !== undefined ? { maxOutputTokens: args.maxOutputTokens } : {}),
      ...(args.toolTimeoutMs !== undefined ? { toolTimeoutMs: args.toolTimeoutMs } : {}),
      ...(args.compress !== undefined ? { compress: args.compress } : {}),
      ...(args.repoMap !== undefined ? { repoMap: args.repoMap } : {}),
      ...(args.lsp ? { lsp: { ...(args.lspConfig !== undefined ? { config: args.lspConfig } : {}) } } : {}),
      ...(args.modelConfig !== undefined ? { modelConfig: args.modelConfig } : {}),
      ...(args.fallbackModels !== undefined ? { fallbackModels: args.fallbackModels } : {}),
      ...(args.contextWindow !== undefined ? { contextWindow: args.contextWindow } : {}),
      ...(args.noBudget ? { noBudget: true } : {}),
      backend: backendKind,
      ...(backendKind === "sandbox" && args.sandboxNetwork === true ? { sandboxNetwork: true } : {}),
      ...(sandboxLoopback ? { sandboxLoopback: true } : {}),
      ...(sandboxReadIsolation ? { sandboxReadIsolation: true } : {}),
      // Absolute: the child runs with -C <workspace>, so a relative prompt path
      // would resolve inside the case's workspace instead of here.
      extraArgv: ["--prompt-file", resolve(promptPath)],
    });
  };

  const suite: ImprovementSuiteOptions = {
    // A real-eval case only means something inside a worktree of its repo, so
    // the directory form implies the repo even without --eval-repo.
    ...(args.evalRepo !== undefined || isRealDir
      ? { repo: { path: args.evalRepo ?? process.cwd(), ...(args.evalLinkDirs ? { linkDirs: args.evalLinkDirs } : {}) } }
      : {}),
    caseTimeoutMs: resolveEvalCaseTimeout(args.evalTimeout),
    ...(args.evalTimeout !== undefined ? { caseTimeoutOverrideMs: args.evalTimeout } : {}),
    ...(args.evalRetries !== undefined ? { retries: args.evalRetries } : {}),
    ...(args.evalRuns !== undefined ? { runs: args.evalRuns } : {}),
    onResult: (r) =>
      process.stderr.write(
        `[improve] ${side} ${r.passed ? "PASS" : "FAIL"} ${r.caseName} reason=${r.reason ?? "?"} turns=${r.turns} elapsed=${r.elapsedMs}ms attempts=${r.attempts}` +
          `${r.timedOut ? " (timed out)" : ""}${r.usage ? ` tokens=${r.usage.totalTokens}` : ""}` +
          `${r.passRate !== undefined ? ` passRate=${r.passRate}` : ""}\n`,
      ),
    onSample: (x) =>
      process.stderr.write(
        `[improve]   ${side} ${x.caseName} sample ${x.run}/${x.runs} ${x.passed ? "PASS" : "FAIL"} turns=${x.turns} elapsed=${x.elapsedMs}ms` +
          `${x.timedOut ? " (timed out)" : ""}${x.usage ? ` tokens=${x.usage.totalTokens}` : ""}\n`,
      ),
  };

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask: Ask = (question) => new Promise<string>((resolve) => rl.question(question, (answer) => resolve(answer)));

  try {
    const result = await runImprove({
      logFile: args.logFile,
      prompt,
      strategy,
      propose:
        args.improveProposal === "strategy"
          ? new ModelStrategyProposalGenerator(model, strategy.current())
          : new ModelProposalGenerator(model, strategy.current()),
      cases,
      makeRun,
      reviewer: interactiveReviewer(ask),
      budget,
      suite,
      ...(customPipeline !== undefined ? { pipeline: customPipeline } : {}),
      pipelineSelection,
    });

    if (!result.failure.failed) {
      process.stdout.write(`[improve] no failure to improve: termination reason "${result.failure.reason}"\n`);
      return;
    }

    process.stdout.write(`\n[improve] proposal ${result.proposal?.id ?? ""} ${result.approved ? "approved" : "rejected"}\n`);
    if (result.approved) {
      if (result.proposal?.kind === "pipeline") {
        const modulePath = result.proposal.pipelineModule;
        try {
          if (!modulePath) throw new Error("pipeline proposal is missing the pipeline module path");
          await loadImprovementPipeline(modulePath, args.cwd ?? process.cwd());
          savePipelineFile(args.pipelineFile, pipelineSelection);
          process.stdout.write(
            `[improve] applied pipeline version ${result.appliedVersion ?? "?"} → ${args.pipelineFile} (${modulePath})\n`,
          );
        } catch (err) {
          process.stderr.write(
            `[improve] pipeline proposal not persisted: ${err instanceof Error ? err.message : String(err)}\n`,
          );
          process.exitCode = 2;
        }
      } else if (result.proposal?.kind === "strategy") {
        if (args.strategy) saveStrategyFile(args.strategy, strategy);
        process.stdout.write(`[improve] applied strategy version ${result.appliedVersion ?? "?"} → ${args.strategy ?? "(in-memory)"}\n`);
      } else {
        savePromptFile(args.promptFile, prompt);
        process.stdout.write(`[improve] applied prompt version ${result.appliedVersion ?? "?"} → ${args.promptFile}\n`);
      }
    } else {
      process.stdout.write(`[improve] unchanged\n`);
    }
    process.stdout.write(`[improve] passRateDelta=${result.diff?.passRateDelta ?? "n/a"} turnsDelta=${result.diff?.turnsDelta ?? "n/a"}\n`);
  } catch (err) {
    // An exhausted budget is a stop, not a crash: the prompt on disk is
    // untouched, and the numbers that were collected stay in the logs.
    if (err instanceof BudgetExceeded) {
      process.stderr.write(
        `[improve] budget exhausted: ${err.message}\n` +
          `[improve] nothing was applied; the prompt at ${args.promptFile} is unchanged. Per-case logs: ${logDir}\n`,
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  } finally {
    rl.close();
  }
}

async function runDreamCommand(args: CliArgs, model: ModelAdapter, usingMock: boolean): Promise<void> {
  if (usingMock) {
    process.stderr.write("--dream requires a real model (MODEL_HUB_URL+MODEL_HUB_TOKEN or MODEL_HUB_BASE_URL+MODEL_HUB_API_KEY+MODEL_NAME).\n");
    process.exitCode = 2;
    return;
  }

  // Adopt a proposal directory (design 14 §7): snapshot → gate → merge.
  if (args.apply) {
    if (args.out) {
      process.stderr.write("--dream cannot take both --out and --apply; they are two separate steps.\n");
      process.exitCode = 2;
      return;
    }
    const memoryFile = args.memoryFile ?? DEFAULT_MEMORY_FILE;
    const store = SemanticMemoryStore.load(memoryFile);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const reviewer: DreamReviewer = async (proposal) => {
      let text = `\n[memory] (${proposal.type}${proposal.confidence ? `, ${proposal.confidence}` : ""}) ${proposal.content}\n`;
      for (const id of proposal.supersedes) {
        const old = store.memories.find((m) => m.id === id);
        text += `  supersedes [${id}] ${old ? old.content : "(unknown id)"}\n`;
      }
      text += `  sources: ${proposal.sources.map((s) => `${basename(s.logPath)}#${s.eventIndex}`).join(", ")}\nKeep? [y/N] `;
      const answer = await new Promise<string>((resolve) => rl.question(text, (a) => resolve(a)));
      return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
    };
    try {
      const result = await applyDream({ proposalDir: args.apply, store, reviewer });
      process.stdout.write(
        `\n[dream] apply snapshot=${result.snapshotPath} proposed=${result.proposed} approved=${result.approved} rejected=${result.rejected} skipped=${result.skippedAlreadyKnown} → ${memoryFile}\n`,
      );
    } finally {
      rl.close();
    }
    return;
  }

  // Propose (the only write is to --out, never the store).
  if (!args.out) {
    process.stderr.write(
      "--dream now works in two steps:\n" +
        "  1) propose: auriga --dream --log-file PATH|--log-dir DIR --out DIR\n" +
        "  2) adopt:   auriga --dream --apply DIR\n" +
        "Docs: docs/design/14-agent-memory.md §7\n",
    );
    process.exitCode = 2;
    return;
  }
  if (!args.logFile && !args.logDir) {
    process.stderr.write(
      "--dream --out requires --log-file PATH or --log-dir DIR (completed session logs).\n" +
        "Example: auriga --dream --log-dir .auriga/runs --out .auriga/dream-2026-12-08\n",
    );
    process.exitCode = 2;
    return;
  }

  const memoryFile = args.memoryFile ?? DEFAULT_MEMORY_FILE;
  const store = SemanticMemoryStore.load(memoryFile);
  const result = await proposeDream({
    model,
    outDir: args.out,
    store,
    ...(args.logDir ? { logDir: args.logDir } : { logFile: args.logFile! }),
  });
  process.stdout.write(
    `\n[dream] proposed=${result.proposals.length} droppedNoSources=${result.droppedNoSources}\n` +
      `  proposal: ${result.proposalFile}\n  diff: ${result.diffFile}\n` +
      `  review the diff, then: auriga --dream --apply ${args.out}\n`,
  );
}

/** `--memory-rollback <snapshot>`: replace the store with a snapshot (design 14 §8). */
async function runMemoryRollbackCommand(args: CliArgs): Promise<void> {
  const memoryFile = args.memoryFile ?? DEFAULT_MEMORY_FILE;
  const store = SemanticMemoryStore.load(memoryFile);
  const snapshots = listSnapshots(store);
  if (snapshots.length === 0) {
    process.stderr.write(`[memory-rollback] no snapshots under ${join(dirname(store.path), "versions")}\n`);
    process.exitCode = 1;
    return;
  }

  const input = args.memoryRollback!;
  const target =
    existsSync(input) ? input : snapshots.find((s) => basename(s) === input);
  if (!target) {
    process.stderr.write(`[memory-rollback] snapshot not found: ${input}\n`);
    process.stderr.write("Available snapshots:\n" + snapshots.map((s) => `  ${basename(s)}`).join("\n") + "\n");
    process.exitCode = 1;
    return;
  }

  const result = rollbackToSnapshot(store, target);
  process.stdout.write(
    `[memory-rollback] restored ${result.restored} entries from ${basename(target)} → ${memoryFile}\n` +
      `[memory-rollback] pre-rollback snapshot kept at ${result.preRollbackPath}\n`,
  );
}

/** `--strategy-rollback <version>`: restore a strategy file to an earlier version. */
async function runStrategyRollbackCommand(args: CliArgs): Promise<void> {
  const path = args.strategy;
  if (!path) {
    process.stderr.write("--strategy-rollback requires --strategy <path>: the strategy file to roll back\n");
    process.exitCode = 2;
    return;
  }
  const version = Number(args.strategyRollback);
  if (!Number.isInteger(version) || version < 1) {
    process.stderr.write(`--strategy-rollback requires a positive integer version (got "${args.strategyRollback}")\n`);
    process.exitCode = 2;
    return;
  }
  const strategy = loadStrategyFile(path);
  const target = strategy.history().find((v) => v.version === version);
  if (!target) {
    process.stderr.write(`[strategy-rollback] version ${version} not found in ${path}\n`);
    process.stderr.write(
      "Available versions:\n" +
        strategy
          .history()
          .map((v) => `  v${v.version} (${v.appliedAt})${v.proposalId ? ` proposal=${v.proposalId}` : ""}`)
          .join("\n") +
        "\n",
    );
    process.exitCode = 1;
    return;
  }
  const restored = strategy.rollback(version);
  saveStrategyFile(path, strategy);
  process.stdout.write(`[strategy-rollback] restored ${path} to v${version} as v${restored}\n`);
}

/** `--pipeline-rollback <version>`: restore the pipeline selection file to an earlier version. */
async function runPipelineRollbackCommand(args: CliArgs): Promise<void> {
  const path = args.pipelineFile;
  if (!existsSync(path)) {
    process.stderr.write(`[pipeline-rollback] pipeline file not found: ${path}\n`);
    process.exitCode = 1;
    return;
  }
  const version = Number(args.pipelineRollback);
  if (!Number.isInteger(version) || version < 1) {
    process.stderr.write(`--pipeline-rollback requires a positive integer version (got "${args.pipelineRollback}")\n`);
    process.exitCode = 2;
    return;
  }
  let pipeline;
  try {
    pipeline = loadPipelineFile(path);
  } catch (err) {
    process.stderr.write(`[pipeline-rollback] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
    return;
  }
  const target = pipeline.history().find((v) => v.version === version);
  if (!target) {
    process.stderr.write(`[pipeline-rollback] version ${version} not found in ${path}\n`);
    process.stderr.write(
      "Available versions:\n" +
        pipeline
          .history()
          .map(
            (v) =>
              `  v${v.version} (${v.appliedAt})${v.proposalId ? ` proposal=${v.proposalId}` : ""} ${v.modulePath ?? "(built-in)"}`,
          )
          .join("\n") +
        "\n",
    );
    process.exitCode = 1;
    return;
  }
  const restored = pipeline.rollback(version);
  savePipelineFile(path, pipeline);
  process.stdout.write(
    `[pipeline-rollback] restored ${path} to v${version} as v${restored} (${target.modulePath ?? "built-in"})\n`,
  );
}

/**
 * Run an eval set end to end. Each case runs as a child `auriga -p` process in
 * its own workspace, so a per-case timeout can actually kill the run.
 */
async function runEvalCommand(args: CliArgs, usingMock: boolean, resolved: ModelResolution): Promise<void> {
  const choice = resolveEvalBackend(args, "eval");
  if (choice === null) return;
  const { backend: backendKind, sandboxReadIsolation, sandboxLoopback, sandboxFallback } = choice;
  if (usingMock) {
    process.stderr.write(
      "--eval requires a real model: an eval run must execute real tool calls, not the scripted demo.\n" +
        `${modelSetupHint()}\n`,
    );
    process.exitCode = 2;
    return;
  }
  const setPath = args.eval!;
  const logDir = args.logDir ?? join(args.cwd ?? process.cwd(), ".auriga", "eval-logs");
  const run = {
    // This module *is* the built CLI entry, so the child runs the same file.
    cliEntry: fileURLToPath(new URL("./cli.js", import.meta.url)),
    logDir,
    maxTurns: args.maxTurns,
    // Same as --improve: the disposable worktree needs D3 to run its tests.
    dangerLevel: resolveDangerLevel(args.dangerLevel ?? 3),
    ...(args.maxOutputTokens !== undefined ? { maxOutputTokens: args.maxOutputTokens } : {}),
    ...(args.toolTimeoutMs !== undefined ? { toolTimeoutMs: args.toolTimeoutMs } : {}),
    ...(args.compress !== undefined ? { compress: args.compress } : {}),
    ...(args.repoMap !== undefined ? { repoMap: args.repoMap } : {}),
    ...(args.planMode ? { planMode: true } : {}),
    ...(args.lsp ? { lsp: { ...(args.lspConfig !== undefined ? { config: args.lspConfig } : {}) } } : {}),
    ...(args.modelConfig !== undefined ? { modelConfig: args.modelConfig } : {}),
    ...(args.fallbackModels !== undefined ? { fallbackModels: args.fallbackModels } : {}),
    ...(args.contextWindow !== undefined ? { contextWindow: args.contextWindow } : {}),
    ...(args.noBudget ? { noBudget: true } : {}),
    backend: backendKind,
    ...(backendKind === "sandbox" && args.sandboxNetwork === true ? { sandboxNetwork: true } : {}),
    ...(sandboxLoopback ? { sandboxLoopback: true } : {}),
    ...(sandboxReadIsolation ? { sandboxReadIsolation: true } : {}),
    ...(sandboxFallback ? { sandboxFallback: true } : {}),
  };
  const suite = {
    setPath,
    run,
    ...(args.evalRepo !== undefined ? { repo: args.evalRepo } : {}),
    ...(args.evalLinkDirs !== undefined ? { linkDirs: args.evalLinkDirs } : {}),
    caseTimeoutMs: resolveEvalCaseTimeout(args.evalTimeout),
    ...(args.evalTimeout !== undefined ? { caseTimeoutOverrideMs: args.evalTimeout } : {}),
    ...(args.evalRetries !== undefined ? { retries: args.evalRetries } : {}),
    ...(args.evalRuns !== undefined ? { runs: args.evalRuns } : {}),
    onProgress: (line: string) => process.stderr.write(`${line}\n`),
  };
  try {
    // Read the baseline before the run spends anything on the model.
    const baseline = args.evalCompare ? loadEvalReport(args.evalCompare) : undefined;
    const summary = await runEvalSuite(suite);
    const outcome = finishEvalRun(setPath, summary, {
      settings: evalRunSettings(run, suite, modelDescriptor(resolved)),
      ...(baseline ? { baseline } : {}),
    });
    process.stdout.write(outcome.report);
    if (outcome.comparison) process.stderr.write(`${formatEvalComparison(outcome.comparison)}\n`);
    process.exitCode = outcome.exitCode;
    // Last, so a path that cannot be written never costs the stdout report.
    if (args.evalOut) writeEvalReport(args.evalOut, outcome.report);
    if (args.evalHistory) recordEvalHistory(args, setPath, summary, resolved);
  } catch (err) {
    process.stderr.write(`[eval] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}

/** Append the finished run to the regression history index and report its verdict against the previous entry. */
function recordEvalHistory(args: CliArgs, setPath: string, summary: EvalSummary, resolved: ModelResolution): void {
  const historyPath = args.evalHistory!;
  try {
    const previous = previousEntryFor(readHistory(historyPath), setPath);
    const commit = gitHead(args.cwd ?? process.cwd());
    const entry = historyEntryFromSummary(summary, {
      set: setPath,
      auriga: AURIGA_VERSION,
      ...(commit !== undefined ? { commit } : {}),
      model: modelDescriptor(resolved),
      ...(args.evalOut !== undefined ? { report: args.evalOut } : {}),
    });
    appendHistoryEntry(historyPath, entry);
    if (previous) {
      const judgement = compareHistoryEntries(previous, entry);
      const noise = judgement.noise
        ? ` (noise ±${Number(judgement.noise.turns.toFixed(2))} turns, ±${Math.round(judgement.noise.elapsedMs)}ms)`
        : "";
      process.stderr.write(`[eval] history vs previous (${previous.at}): ${judgement.verdict}${noise}\n`);
      for (const reason of judgement.reasons) process.stderr.write(`[eval]   · ${reason}\n`);
    } else {
      process.stderr.write(`[eval] history: first entry for ${setPath} in ${historyPath}\n`);
    }
  } catch (err) {
    process.stderr.write(`[eval] history not recorded: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

/** `--eval-memory-ab <dir>`: run a memory A/B set (with vs without memory). */
async function runMemoryAbCommand(args: CliArgs, usingMock: boolean): Promise<void> {
  const choice = resolveEvalBackend(args, "memory-ab");
  if (choice === null) return;
  const { backend: backendKind, sandboxReadIsolation, sandboxLoopback, sandboxFallback } = choice;
  if (usingMock) {
    process.stderr.write("--eval-memory-ab requires a real model.\n" + `${modelSetupHint()}\n`);
    process.exitCode = 2;
    return;
  }
  const setDir = args.evalMemoryAb!;
  const logDir = args.logDir ?? join(args.cwd ?? process.cwd(), ".auriga", "memory-ab-logs");
  const base = {
    cliEntry: fileURLToPath(new URL("./cli.js", import.meta.url)),
    logDir,
    maxTurns: args.maxTurns,
    // Memory A/B tasks only write inside the workspace (D1), never run tests.
    dangerLevel: resolveDangerLevel(args.dangerLevel ?? 1),
    ...(args.maxOutputTokens !== undefined ? { maxOutputTokens: args.maxOutputTokens } : {}),
    ...(args.toolTimeoutMs !== undefined ? { toolTimeoutMs: args.toolTimeoutMs } : {}),
    ...(args.compress !== undefined ? { compress: args.compress } : {}),
    ...(args.repoMap !== undefined ? { repoMap: args.repoMap } : {}),
    ...(args.lsp ? { lsp: { ...(args.lspConfig !== undefined ? { config: args.lspConfig } : {}) } } : {}),
    ...(args.modelConfig !== undefined ? { modelConfig: args.modelConfig } : {}),
    ...(args.fallbackModels !== undefined ? { fallbackModels: args.fallbackModels } : {}),
    ...(args.contextWindow !== undefined ? { contextWindow: args.contextWindow } : {}),
    ...(args.noBudget ? { noBudget: true } : {}),
    backend: backendKind,
    ...(backendKind === "sandbox" && args.sandboxNetwork === true ? { sandboxNetwork: true } : {}),
    ...(sandboxLoopback ? { sandboxLoopback: true } : {}),
    ...(sandboxReadIsolation ? { sandboxReadIsolation: true } : {}),
    ...(sandboxFallback ? { sandboxFallback: true } : {}),
  };
  try {
    const set = loadMemoryAbSet(resolve(setDir));
    const modelArgv = args.model !== undefined ? ["--model", args.model] : [];
    const runWith = buildEvalRun({ ...base, extraArgv: [...modelArgv, "--memory-file", set.seedMemoryFile] });
    const runWithout = buildEvalRun({ ...base, extraArgv: [...modelArgv, "--no-memory"] });
    const report = await runMemoryAb(set, runWith, runWithout, {
      ...(args.evalRuns !== undefined ? { runs: args.evalRuns } : {}),
      caseTimeoutMs: args.evalTimeout ?? 120_000,
      onProgress: (line) => process.stderr.write(`${line}\n`),
    });
    const text = formatMemoryAbReport(report);
    process.stderr.write(formatMemoryAbSummary(report));
    process.stdout.write(text);
    if (args.evalOut) writeEvalReport(args.evalOut, text);
  } catch (err) {
    process.stderr.write(`[memory-ab] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}

/**
 * Skills for a run: the explicit `--skills` directories first, then the
 * conventional `<git root>/.agents/skills`, then `~/.agents/skills`. A name
 * already taken is not shadowed, so an explicit skill wins over a project one,
 * and a project one over the user's (design §10). A broken skill is reported
 * and skipped; the others still load.
 */
async function loadConfiguredSkills(args: CliArgs, cwd: string): Promise<Skill[]> {
  const catalog = await loadConfiguredSkillCatalog(args, cwd);
  return catalog.skills;
}

async function loadConfiguredSkillCatalog(args: CliArgs, cwd: string): Promise<SkillCatalog> {
  const discovered = await discoverSkillDirs(cwd);
  const dirs = [...(args.skillDirs ?? []), ...discovered.project, ...discovered.user];
  const catalog = new SkillCatalog(dirs);
  const { failures } = await catalog.reload();
  for (const f of failures) {
    process.stderr.write(`[auriga] skill load failed: ${f.dir} — ${f.error}\n`);
  }
  return catalog;
}

/** One goal per stdin line: `{"type":"user","message":{"role":"user","content":"…"}}`. */
async function* streamJsonGoals(): AsyncGenerator<string> {
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    const text = line.trim();
    if (!text) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`--input-format stream-json: not valid JSON: ${text}`);
    }
    const record = parsed as { type?: unknown; message?: { content?: unknown } };
    if (record?.type !== "user" || typeof record.message?.content !== "string") {
      throw new Error(
        '--input-format stream-json: expected {"type":"user","message":{"role":"user","content":"…"}}',
      );
    }
    yield record.message.content;
  }
}

/** Read `--mcp-config`; a config problem is a usage error, not a warning. */
function mcpEntriesFor(args: CliArgs): McpServerEntry[] | null {
  if (!args.mcpConfig) return [];
  try {
    return loadMcpConfig(args.mcpConfig);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return null;
  }
}

/**
 * Serve ACP over stdio. Nothing but ACP messages may reach stdout, so every
 * diagnostic here goes to stderr.
 */
async function runAcpCommand(args: CliArgs): Promise<void> {
  const skills = await loadConfiguredSkills(args, args.cwd ?? process.cwd());
  const memory = args.noMemory ? undefined : SemanticMemoryStore.load(args.memoryFile ?? DEFAULT_MEMORY_FILE);
  const mcpEntries = mcpEntriesFor(args);
  if (!mcpEntries) return;

  let lspServers: LspServerSpec[] | undefined;
  if (effectiveLsp(args)) {
    try {
      lspServers = loadLspServers(args.lspConfig);
    } catch (err) {
      process.stderr.write(`[lsp] ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 2;
      return;
    }
  }

  let hookSettings;
  try {
    hookSettings = loadHookSettings();
  } catch (err) {
    process.stderr.write(`[hooks] ${err instanceof Error ? err.message : String(err)}\n`);
  }

  let resolved: ModelResolution;
  try {
    resolved = modelSource(args);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${modelSetupHint()}\n`);
    process.exitCode = 2;
    return;
  }
  const usingMock = resolved.kind === "mock";
  // Same rule as --print: an editor must not receive a scripted demo it did
  // not ask for, because a demo writes files and reports a finished turn.
  if (usingMock && !args.mock) {
    process.stderr.write(
      "no real model configured; refusing to serve the scripted demo over ACP.\n" +
        `${modelSetupHint()}\n` +
        "Or pass --mock to run the demo deliberately.\n",
    );
    process.exitCode = 2;
    return;
  }

  const contextWindow = args.contextWindow ?? (resolved.kind !== "mock" ? resolved.contextWindowTokens : undefined);

  // Loaded here rather than at startup: the SDK is only needed to serve ACP,
  // and every other command should start without paying for it.
  const { serveAcp } = await import("./host/acp/server.js");
  const repoMap = effectiveRepoMap(args);
  const connection = serveAcp(
    {
      version: AURIGA_VERSION,
      // A scripted demo is not a credential, so it does not count as configured.
      modelConfigured: !usingMock,
      modelSetupHint: modelSetupHint(),
      modelCatalog: modelCatalog(resolved),
      // The editor is the approval surface (H2-5 asks the client above this
      // level), so the baseline here is read-only.
      dangerLevel: (args.dangerLevel ?? 0) as DangerLevel,
      maxTurns: args.maxTurns,
      maxOutputTokens: args.maxOutputTokens,
      ...(args.toolTimeoutMs !== undefined ? { toolTimeoutMs: args.toolTimeoutMs } : {}),
      systemPrompt: loadPromptFile(args.promptFile).current(),
      ...(args.appendSystemPrompt !== undefined ? { appendSystemPrompt: args.appendSystemPrompt } : {}),
      ...(skills.length > 0 ? { skills } : {}),
      ...(memory ? { memory } : {}),
      ...(mcpEntries.length > 0 ? { mcpServers: mcpEntries } : {}),
      ...(args.mcpSampling ? { mcpSampling: true } : {}),
      ...(hookSettings ? { hookSettings } : {}),
      // Only a configured context window lets the host report usage_update.
      ...(contextWindow !== undefined ? { contextWindowTokens: contextWindow } : {}),
      ...(args.noBudget ? { noBudget: true } : {}),
      ...(args.compress !== undefined ? { compress: args.compress } : {}),
      ...(repoMap !== undefined ? { repoMap } : {}),
      ...(args.planMode ? { planMode: true } : {}),
      ...(lspServers ? { lsp: lspServers } : {}),
    },
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    Writable.toWeb(process.stdout),
  );
  try {
    await connection.closed;
  } finally {
    // Usage reports are fire-and-forget; drain them before the process exits
    // (ACP returns before main's try/finally and used to skip this flush).
    await flushHubUsage();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) {
    process.stdout.write(`${AURIGA_VERSION}\n`);
    return;
  }
  if (args.help) {
    printHelp();
    return;
  }
  if (args.unknownOption) {
    process.stderr.write(`unknown option: ${args.unknownOption}\nRun "auriga --help" for supported flags.\n`);
    process.exitCode = 2;
    return;
  }
  if (args.usageError) {
    process.stderr.write(`${args.usageError}\nRun "auriga --help" for supported flags.\n`);
    process.exitCode = 2;
    return;
  }
  if (args.json && args.outputFormat !== undefined && args.outputFormat !== "json") {
    process.stderr.write(`--json conflicts with --output-format ${args.outputFormat}.\n`);
    process.exitCode = 2;
    return;
  }
  const streamJson = args.outputFormat === "stream-json";
  const inputStreamJson = args.inputFormat === "stream-json";
  if (inputStreamJson) {
    // Every turn comes from stdin, on one session, so a goal on the command
    // line or a resume flag would only contradict it.
    if (args.goal) {
      process.stderr.write("--input-format stream-json takes its goals from stdin; drop the goal argument.\n");
      process.exitCode = 2;
      return;
    }
    if (args.resume || args.resumeId !== undefined || args.continueLast) {
      process.stderr.write("--input-format stream-json cannot be combined with --resume or --continue.\n");
      process.exitCode = 2;
      return;
    }
  }
  if (args.sessionId !== undefined) {
    if (args.logFile !== undefined) {
      process.stderr.write("--session-id cannot be combined with --log-file: a session is its own log file.\n");
      process.exitCode = 2;
      return;
    }
    if (args.resume || args.resumeId !== undefined || args.continueLast) {
      process.stderr.write("--session-id cannot be combined with --resume or --continue: it names a new session.\n");
      process.exitCode = 2;
      return;
    }
    if (!isSessionId(args.sessionId)) {
      process.stderr.write(`--session-id must be a UUID: ${args.sessionId}\n`);
      process.exitCode = 2;
      return;
    }
  }
  if (args.resumeId !== undefined && args.logFile !== undefined) {
    process.stderr.write("--resume <uuid> cannot be combined with --log-file: the session file is the log.\n");
    process.exitCode = 2;
    return;
  }
  if (args.continueLast && args.logFile !== undefined) {
    process.stderr.write("--continue cannot be combined with --log-file: it continues a stored session.\n");
    process.exitCode = 2;
    return;
  }
  if (args.continueLast && (args.resume || args.resumeId !== undefined)) {
    process.stderr.write("--continue cannot be combined with --resume: pick one session to continue.\n");
    process.exitCode = 2;
    return;
  }
  if (args.resume && args.logFile === undefined) {
    process.stderr.write("--resume requires --log-file PATH; to continue a stored session use --resume <uuid> or --continue.\n");
    process.exitCode = 2;
    return;
  }
  if ((args.resumeId !== undefined || args.continueLast) && !args.goal) {
    process.stderr.write("--resume <uuid> and --continue need a goal to run on the session.\n");
    process.exitCode = 2;
    return;
  }
  if (args.command === "doctor") {
    const report = runDoctor({
      engines: NODE_ENGINES,
      cwd: args.cwd ?? process.cwd(),
      ...(args.modelConfig !== undefined ? { modelConfig: args.modelConfig } : {}),
      ...(args.mcpConfig !== undefined ? { mcpConfig: args.mcpConfig } : {}),
      ...(args.lspConfig !== undefined ? { lspConfig: args.lspConfig } : {}),
    });
    if (args.acpCheck) {
      const check = await acpSelfCheck({ entry: process.argv[1] ?? "" });
      report.checks.push(check);
      if (check.status === "fail") report.exitCode = 1;
    }
    process.stdout.write(formatDoctorReport(report));
    process.exitCode = report.exitCode;
    return;
  }
  if (args.command === "auth") {
    if (args.goal !== "login") {
      process.stderr.write("Usage: auriga auth login [--model-config <path>]\n");
      process.exitCode = 2;
      return;
    }
    try {
      const result = await runAuthLogin({
        env: process.env,
        ...(args.modelConfig !== undefined ? { modelConfig: args.modelConfig } : {}),
        onAuthorizeUrl: (url) => {
          process.stderr.write(`Open this URL to log in:\n${url}\n`);
        },
      });
      process.stdout.write(`Logged in as ${result.user.email} (${result.org.slug})\n`);
      process.stdout.write(`Identity saved to ${result.identityPath}\n`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[auth] ${message}\n`);
      process.exitCode = err instanceof AuthLoginError ? err.exitCode : 1;
    }
    return;
  }
  if (args.command === "acp") {
    await runAcpCommand(args);
    return;
  }
  if (args.command === "update") {
    process.exitCode = runUpdateCommand({
      currentVersion: AURIGA_VERSION,
      packageRoot: fileURLToPath(new URL("..", import.meta.url)),
    });
    return;
  }
  if (args.command === "stats") {
    await runStatsCommand(args);
    return;
  }
  if (args.command === "trace") {
    await runTraceCommand(args);
    return;
  }
  if (args.command === "sessions") {
    await runSessionsCommand(args);
    return;
  }
  if (args.command === "history") {
    await runHistoryCommand(args);
    return;
  }
  if (args.command === "regression") {
    let resolvedRegression: ModelResolution;
    try {
      resolvedRegression = modelSource(args);
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${modelSetupHint()}\n`);
      process.exitCode = 2;
      return;
    }
    await runRegressionCommand(args, {
      usingMock: resolvedRegression.kind === "mock",
      resolved: resolvedRegression,
      version: AURIGA_VERSION,
    });
    return;
  }
  if (args.command === "checkpoint") {
    await runCheckpointCommand(args, args.cwd ?? process.cwd());
    return;
  }
  if (args.command === "plan" && await runPlanManagementCommand(args, args.cwd ?? process.cwd())) return;
  if (args.memoryRollback !== undefined) {
    await runMemoryRollbackCommand(args);
    return;
  }
  if (args.strategyRollback !== undefined) {
    await runStrategyRollbackCommand(args);
    return;
  }
  if (args.pipelineRollback !== undefined) {
    await runPipelineRollbackCommand(args);
    return;
  }
  // With nothing to do, a terminal is a session waiting for its first goal;
  // anything else (a pipe, --print, an editor) still gets the usage text,
  // because there is no one there to type.
  const waitsForGoal =
    !(args.command === "plan" && /^execute\s+\S+$/.test(args.goal)) &&
    process.stdin.isTTY === true &&
    !args.nonInteractive &&
    !args.json &&
    args.outputFormat !== "json";
  if (!args.goal && !args.resume && !args.improve && !args.dream && !args.eval && !args.evalMemoryAb && !inputStreamJson && !waitsForGoal) {
    printHelp(true);
    process.exitCode = 2;
    return;
  }
  const jsonOutput = args.json || args.outputFormat === "json";
  // A machine-readable stream is never an interactive prompt.
  const isPrint = args.nonInteractive || jsonOutput || streamJson || inputStreamJson;
  const mcpEntries = mcpEntriesFor(args);
  if (!mcpEntries) return;

  const workspaceCwd = args.cwd ?? process.cwd();
  const skillCatalog = await loadConfiguredSkillCatalog(args, workspaceCwd);
  const skills = skillCatalog.skills;
  const agentsMd = (await collectAgentsMd(workspaceCwd)).text;

  // User-level hooks only. A broken settings file is a warning, not a crash:
  // the run must still work when a hook author makes a typo.
  let hostHooks: SettingsHooks | undefined;
  try {
    hostHooks = new SettingsHooks(loadHookSettings(), { cwd: workspaceCwd });
    hostHooks.setSession({
      permissionMode: (args.dangerLevel ?? 0) >= 3 ? "bypassPermissions" : "default",
    });
  } catch (err) {
    process.stderr.write(`[hooks] ${err instanceof Error ? err.message : String(err)}\n`);
  }

  // Memory loads by default (design 14 §5.1): `.auriga/memory.jsonl` in the
  // workspace, `--memory-file` to point elsewhere, `--no-memory` to opt out. A
  // missing file loads an empty store, so a repo without memory behaves exactly
  // as before and the prompt gains zero bytes.
  const memory = !args.dream && !args.noMemory ? SemanticMemoryStore.load(args.memoryFile ?? DEFAULT_MEMORY_FILE) : undefined;
  const memoryIndex = memory && memory.activeMemories.length > 0 ? renderMemoryIndex(memory.activeMemories) : undefined;
  let model: ModelAdapter;
  let usingMock: boolean;
  let resolvedSource: ModelResolution;
  try {
    resolvedSource = modelSource(args);
    model = adapterFor(resolvedSource);
    usingMock = resolvedSource.kind === "mock";
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${modelSetupHint()}\n`);
    process.exitCode = 2;
    return;
  }

  if (args.evalMemoryAb) {
    await runMemoryAbCommand(args, usingMock);
    return;
  }

  if (args.eval) {
    await runEvalCommand(args, usingMock, resolvedSource);
    return;
  }

  if (args.improve) {
    await runImproveCommand(args, model, usingMock);
    return;
  }

  if (args.dream) {
    await runDreamCommand(args, model, usingMock);
    return;
  }

  // Pre-request token budget: an explicit window wins, then the model config's
  // contextWindowTokens. Without one the budget stays off (unchanged behavior).
  const contextWindow = args.noBudget
    ? undefined
    : args.contextWindow ?? (resolvedSource.kind !== "mock" ? resolvedSource.contextWindowTokens : undefined);
  if (!args.noBudget && contextWindow === undefined && resolvedSource.kind !== "mock") {
    process.stderr.write("[budget] off: no context window configured (use --context-window <n> or --no-budget)\n");
  }

  // A scripted demo in --print mode is indistinguishable from a real run to a
  // supervising process: it exits 0 and writes files. Refuse it unless the
  // caller asked for the demo explicitly, so an integration that forgot to
  // pass credentials fails loudly instead of reporting a fake success.
  if (isPrint && usingMock && !args.mock) {
    process.stderr.write(
      "no real model configured; refusing to run the scripted demo in --print/--json mode.\n" +
        `${modelSetupHint()}\n` +
        "Or pass --mock to run the demo deliberately.\n",
    );
    process.exitCode = 2;
    return;
  }

  const dangerLevel: DangerLevel = resolveDangerLevel(args.dangerLevel);
  let lspService: LspDiagnosticsService | undefined;
  if (effectiveLsp(args)) {
    try {
      lspService = new LspDiagnosticsService({ cwd: workspaceCwd, servers: loadLspServers(args.lspConfig) });
    } catch (err) {
      process.stderr.write(`[lsp] ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 2;
      return;
    }
  }
  const planController = new PlanController(new PlanStore(workspaceCwd));
  planController.mode = args.planMode ? "plan" : "execute";
  // Only an interactive session may ask for a higher level; a pipe, --print or
  // an editor keeps the plain policy, so nothing starts prompting a supervisor.
  const basePermission = new DangerLevelPermission(dangerLevel);
  const interactivePermission: Permission = isPrint ? basePermission : new InteractivePermission(basePermission);
  // Plan mode is the outermost gate: an interactive "allow" cannot bypass it.
  const sessionPermission: Permission = new PlanPermission(interactivePermission, () => planController.mode === "plan");
  const backendKind = argsBackendKind(args);
  // An explicit sandbox request demands a real wrapper: refuse to start a
  // normal session on a host that would otherwise fail every shell call (or
  // silently run unsandboxed). The eval family has the same preflight in
  // resolveEvalBackend so it fails before spending model tokens.
  if (backendKind === "sandbox" && !sandboxAvailable()) {
    process.stderr.write(`[sandbox] ${sandboxUnavailableError() ?? "workspace sandbox is unavailable"}\n`);
    process.exitCode = 2;
    return;
  }
  const repoMap = effectiveRepoMap(args);
  const runtime = buildRuntime({
    cwd: args.cwd ?? process.cwd(),
    maxTurns: args.maxTurns,
    maxOutputTokens: args.maxOutputTokens,
    ...(args.toolTimeoutMs !== undefined ? { toolTimeoutMs: args.toolTimeoutMs } : {}),
    dangerLevel,
    permission: sessionPermission,
    model,
    systemPrompt: loadPromptFile(args.promptFile).current(),
    ...(agentsMd ? { agentsMd } : {}),
    ...(args.appendSystemPrompt !== undefined ? { appendSystemPrompt: args.appendSystemPrompt } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(memory ? { memory } : {}),
    ...(memoryIndex ? { memoryIndex } : {}),
    ...(args.compress && !usingMock ? { compress: args.compress } : {}),
    ...(repoMap !== undefined ? { repoMap } : {}),
    ...(contextWindow !== undefined ? { contextWindowTokens: contextWindow } : {}),
    backend: backendKind,
    ...(backendKind === "sandbox"
      ? {
          sandbox: {
            mode: "workspace" as const,
            allowNetwork: args.sandboxNetwork === true,
            ...(args.sandboxLoopback === true ? { allowLoopbackNetwork: true } : {}),
            ...(args.sandboxReadIsolation || args.sandbox === "strict" ? { isolateReads: true } : {}),
          },
        }
      : {}),
    ...(hostHooks ? { hostHooks } : {}),
  });
  runtime.registry.register(updatePlanTool(planController));
  runtime.assembler = new PlanModeAssembler(runtime.assembler, planController);
  const { config } = runtime;
  // MCP tools join the session's own registry, so a tool call reaches them the
  // same way it reaches a built-in. Sampling is opt-in: without --mcp-sampling
  // the client does not advertise the capability and refuses the request.
  let samplingLog: EventLog | undefined;
  const sampling = args.mcpSampling
    ? createModelSamplingHandler({
        model,
        onUsage: ({ model: answered, usage }) => {
          if (usage) {
            samplingLog?.append({
              type: "usage",
              usage,
              ...(answered.length > 0 && answered !== "unknown" ? { model: answered } : {}),
            });
          }
        },
        onSwitchEvents: (events) => {
          for (const event of events) samplingLog?.append(event);
        },
      })
    : undefined;
  const mcpClients = await connectMcpServers(
    new MapPluginHost(runtime.registry),
    mcpEntries,
    mcpRootsForCwd(workspaceCwd),
    sampling ? { sampling } : {},
  );
  try {
    const deps: LoopDeps = {
      assembler: runtime.assembler,
      model: runtime.model,
      registry: runtime.registry,
      executor: runtime.executor,
      backend: runtime.backend,
      config,
      hooks: runtime.hooks,
      getPlanMode: () => planController.mode === "plan",
      ...(hostHooks ? { hostHooks } : {}),
      ...(lspService ? { diagnostics: lspService } : {}),
    };
    if (args.verify) deps.verifyCommand = args.verify;
    // One source for the event log: --log-file, a stored session, or a new one.
    let sessionId: string | undefined;
    let transcriptPath: string | undefined;
    if (args.logFile) {
      deps.log = args.resume ? FileEventLog.load(args.logFile) : FileEventLog.create(args.logFile);
      transcriptPath = args.logFile;
    } else if (args.resumeId !== undefined || args.continueLast) {
      const store = new SessionStore({ cwd: config.cwd });
      const id = args.resumeId ?? store.latest()?.sessionId;
      if (id === undefined) {
        process.stderr.write(`--continue: no session to continue in ${store.cwd}\n`);
        process.exitCode = 2;
        return;
      }
      try {
        deps.log = store.load(id);
      } catch (err) {
        // A session of another workspace is not resumed here: its tools would
        // run in the wrong directory. Say where it lives instead.
        const elsewhere = store.listAll().find((entry) => entry.sessionId === id);
        const hint = elsewhere?.cwd ? ` (it belongs to ${elsewhere.cwd}; rerun with -C ${elsewhere.cwd})` : "";
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}${hint}\n`);
        process.exitCode = 2;
        return;
      }
      sessionId = id;
      transcriptPath = store.pathFor(id);
    } else {
      // Every run is a session: without --log-file it lands in the session
      // directory, so `--resume <id>` and an ACP session/load can pick it up.
      const store = new SessionStore({ cwd: config.cwd });
      try {
        const created = store.create(args.sessionId);
        deps.log = created.log;
        sessionId = created.id;
        transcriptPath = created.path;
      } catch (err) {
        process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
        process.exitCode = 2;
        return;
      }
    }

    // A resumed session already has turns in its log; `--max-turns` is this
    // run's budget on top of them, the same way ACP counts from where the
    // session already is. Without this a session past the cap dies on turn one.
    if (args.resume || args.resumeId !== undefined || args.continueLast) {
      const turnsBefore = deps.log.events.filter((e) => e.type === "assistant").length;
      if (turnsBefore > 0) config.maxTurns = turnsBefore + config.maxTurns;
    }

    if (sessionId) {
      deps.sessionId = sessionId;
      deps.planSessionId = sessionId;
    }
    if (transcriptPath) deps.transcriptPath = transcriptPath;
    samplingLog = deps.log;
    if (hostHooks) {
      hostHooks.setSession({
        ...(sessionId ? { sessionId } : {}),
        ...(transcriptPath ? { transcriptPath } : {}),
      });
      deps.hostHooks = hostHooks;
    }

    // `--output-format stream-json` writes the very payloads an editor receives,
    // one JSON object per line (design §8.3). The mapper is imported here so an
    // ordinary run still starts without loading the ACP SDK.
    const baseLog = deps.log;
    let stopReasonForTerm: ((term: Termination) => string) | undefined;
    if (streamJson && baseLog) {
      const [{ updateFor }, { stopReasonFor }, { tapLog }] = await Promise.all([
        import("./host/update.js"),
        import("./host/acp/map.js"),
        import("./host/stream.js"),
      ]);
      stopReasonForTerm = stopReasonFor;
      const previousText = new Map<string, string>();
      const contextWindow = resolvedSource.kind === "mock" ? undefined : resolvedSource.contextWindowTokens;
      const tapped = tapLog(baseLog, (event) => {
        const update = updateFor(event, config.cwd, previousText, contextWindow);
        if (update) process.stdout.write(`${JSON.stringify({ sessionId: sessionId ?? null, update })}\n`);
      });
      deps.log = tapped.log;
      deps.onDelta = tapped.onDelta;
      samplingLog = deps.log;
    }

    const progress = (args.progress || args.verbose) && !args.quiet;
    if (progress) {
      const started = Date.now();
      const shownHints = new Set<string>();
      process.stderr.write(`[progress] start cwd=${config.cwd} maxTurns=${config.maxTurns}\n`);
      deps.onToolStart = (call) => {
        process.stderr.write(`[progress] ${Date.now() - started}ms tool → ${call.name}\n`);
      };
      deps.onToolSettle = (call, result) => {
        process.stderr.write(`[progress] ${Date.now() - started}ms ${result.ok ? "✓" : "✗"} ${call.name}\n`);
        if (!result.ok) {
          const hint = permissionHint(result.error ?? "", dangerLevel);
          if (hint && !shownHints.has(hint)) {
            shownHints.add(hint);
            process.stderr.write(`${hint}\n`);
          }
        }
      };
    }

    if (args.command === "plan" && /^execute\s+\S+$/.test(args.goal)) {
      await runPlanExecuteCommand(args, deps, planController);
      return;
    }

    if (isPrint) {
      const report = (term: Termination): void => {
        if (streamJson) {
          // The stream ends with the turn's outcome, the way a prompt response does.
          process.stdout.write(`${JSON.stringify({
            sessionId: sessionId ?? null,
            stopReason: stopReasonForTerm ? stopReasonForTerm(term) : term.reason,
            ...(planController.current ? { plan: planController.current } : {}),
            usage: term.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          })}\n`);
        } else if (jsonOutput) {
          process.stdout.write(`${JSON.stringify({
            reason: term.reason,
            turns: term.turns,
            lastOutput: term.lastOutput,
            logFile: args.logFile ?? null,
            sessionId: sessionId ?? null,
            ...(planController.current ? { plan: planController.current } : {}),
            usage: term.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          })}\n`);
        } else {
          process.stdout.write(`${term.lastOutput}\n`);
        }
      };

      if (inputStreamJson) {
        // One turn per stdin line on the same session; the last turn decides
        // the exit code, and closing stdin ends the run.
        let last: Termination | undefined;
        try {
          for await (const goal of streamJsonGoals()) {
            last = await runAgentLoop(goal, deps);
            report(last);
          }
        } catch (err) {
          process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
          process.exitCode = 2;
          return;
        }
        process.exitCode = last ? exitCodeForReason(last.reason) : 0;
        return;
      }

      const term = args.resume
        ? await resumeAgentLoop(deps)
        : args.resumeId !== undefined || args.continueLast
          ? await resumeAgentLoop(deps, args.goal)
          : await runAgentLoop(args.goal, deps);
      report(term);
      if (args.planMode && planController.current && !args.quiet && !jsonOutput && !streamJson) {
        process.stderr.write(`${planSummary(planController.current)}\n`);
      }
      if (!args.quiet && !jsonOutput && !streamJson) {
        process.stderr.write(`[${term.reason}] turns=${term.turns}\n`);
      }
      // A supervising process decides success from the exit code, not from stdout.
      process.exitCode = args.planMode && !planController.current ? 1 : exitCodeForReason(term.reason);
      return;
    }

    await runInteractive(args.goal, deps, {
      usingMock,
      cwd: config.cwd,
      dangerLevel,
      resolved: resolvedSource,
      permission: sessionPermission,
      planController,
      checkpointStore: new CheckpointStore(config.cwd),
      skills: skillCatalog,
      sessionId: () => sessionId,
      newSession: () => {
        const store = new SessionStore({ cwd: config.cwd });
        const created = store.create();
        deps.log = created.log;
        samplingLog = created.log;
        sessionId = created.id;
        deps.sessionId = created.id;
        deps.planSessionId = created.id;
        return created.id;
      },
    });
  } finally {
    // Language servers and MCP children must not outlive the session.
    if (lspService) await lspService.close();
    await closeMcpServers(mcpClients);
    // Usage reports are fire-and-forget and this process is about to exit;
    // drain them before the last model call's row is lost.
    await flushHubUsage();
  }
}

void main();
