import { isSessionId } from "../host/session/store.js";
import type { DangerLevel } from "../types.js";
import type { RepoMapOptions } from "../context/repo-map.js";

/** Public default: workspace writes only. Shell and writes outside cwd need an explicit flag. */
export const DEFAULT_DANGER_LEVEL: DangerLevel = 1;

export function resolveDangerLevel(
  value: number | undefined,
  fallback: DangerLevel = DEFAULT_DANGER_LEVEL,
): DangerLevel {
  return (value ?? fallback) as DangerLevel;
}

export interface CliArgs {
  goal: string;
  nonInteractive: boolean;
  improve: boolean;
  dream: boolean;
  version: boolean;
  help: boolean;
  json: boolean;
  /** `--output-format`; `--json` stays a separate flag so the two can be compared. */
  outputFormat?: OutputFormat;
  /** `--input-format stream-json`: one user message per stdin line, one turn each. */
  inputFormat?: InputFormat;
  /** `--append-system-prompt`: host instructions appended above the tool list. */
  appendSystemPrompt?: string;
  /** A flag that was given an illegal or missing value; reported as a usage error. */
  usageError?: string;
  /** `doctor`, `stats`, `acp`, `auth` and `update`; other tokens become the goal. */
  command?: Subcommand;
  progress: boolean;
  quiet: boolean;
  verbose: boolean;
  unknownOption?: string;
  maxTurns: number;
  maxOutputTokens: number;
  /** `--tool-timeout <ms>`: executor per-tool timeout; omitted uses 120000, 0 disables. */
  toolTimeoutMs?: number;
  logFile?: string;
  /** `--session-id`: create the session under this UUID instead of a random one. */
  sessionId?: string;
  promptFile: string;
  /** Versioned pipeline selection JSON (`--pipeline-file`, default .auriga/pipeline.json). */
  pipelineFile: string;
  evalSet?: string;
  eval?: string;
  evalRepo?: string;
  evalTimeout?: number;
  evalRetries?: number;
  evalRuns?: number;
  evalLinkDirs?: string[];
  evalOut?: string;
  evalCompare?: string;
  /** `--eval-memory-ab <dir>`: run the memory A/B set (with vs without memory). */
  evalMemoryAb?: string;
  /** `--eval-history <path>`: append this run to the regression history index (JSONL). */
  evalHistory?: string;
  strategy?: string;
  /** `--improve-proposal`: which generator --improve uses (default prompt). */
  improveProposal?: "prompt" | "strategy";
  /** `--improve-pipeline <path>`: custom JS module implementing ImprovementPipeline. */
  improvePipeline?: string;
  compress?: number;
  /** Repository symbol map options; ordinary sessions enable the map by default. */
  repoMap?: RepoMapOptions;
  /** `--no-repo-map`: disable the default repository symbol map for this run. */
  noRepoMap?: boolean;
  /** Draft a human-reviewed plan without allowing workspace side effects. */
  planMode?: boolean;
  /** `--lsp`: explicitly enable post-edit LSP diagnostics (ordinary sessions default on). */
  lsp?: boolean;
  /** `--no-lsp`: disable the default post-edit LSP diagnostics for this run. */
  noLsp?: boolean;
  /** `--lsp-config <path>`: extra language servers JSON; implies `--lsp`. */
  lspConfig?: string;
  /** `--since`: stats/search window (`7d`/`24h`/`30m`/`YYYY-MM-DD`). */
  since?: string;
  /** `--project`: only sessions whose recorded cwd equals this path. */
  project?: string;
  /** `--failure`: failure category filter for `sessions search`. */
  failure?: string;
  /** `--at`: 1-based source event line for `sessions fork`. */
  at?: number;
  /** `--context-window`: model context window in tokens; enables the request budget. */
  contextWindow?: number;
  /** `--no-budget`: disable the pre-request token budget. */
  noBudget?: boolean;
  /** `--backend`: execution backend (local default; sandbox wraps run_shell/scripts). */
  backend?: "local" | "sandbox";
  /** `--sandbox`: off (default), workspace (sandbox-exec on macOS, bubblewrap on Linux), or strict (sandbox + read isolation, fail when no wrapper). */
  sandbox?: "off" | "workspace" | "strict";
  /** `--sandbox-network`: allow network inside the workspace sandbox. */
  sandboxNetwork?: boolean;
  /** `--sandbox-loopback`: with network denied, still allow localhost bind/inbound/outbound (local test servers). */
  sandboxLoopback?: boolean;
  /** `--sandbox-read-isolation`: deny all host reads except the explicit allowlist inside the workspace sandbox. */
  sandboxReadIsolation?: boolean;
  resume?: boolean;
  /** `--resume <uuid>`: continue that stored session with a new goal. */
  resumeId?: string;
  /** `--continue`: continue the most recent session of this directory. */
  continueLast?: boolean;
  skillDirs?: string[];
  dangerLevel?: number;
  memoryFile?: string;
  /** `--no-memory`: skip the default `.auriga/memory.jsonl` index and tool. */
  noMemory?: boolean;
  logDir?: string;
  /** `--dream --out DIR`: write Dream proposals to DIR without touching the store. */
  out?: string;
  /** `--dream --apply DIR`: adopt the proposal directory (snapshot, gate, merge). */
  apply?: string;
  /** `--memory-rollback <snapshot>`: replace the store with a snapshot (path or filename). */
  memoryRollback?: string;
  /** `--strategy-rollback <version>`: restore a strategy file to an earlier version. */
  strategyRollback?: string;
  /** `--pipeline-rollback <version>`: restore the pipeline selection file to an earlier version. */
  pipelineRollback?: string;
  /** `--improve-budget-runs`: max eval runs per A/B side (default 20). */
  improveBudgetRuns?: number;
  /** `--improve-budget-turns`: max turns in a single run (default 50). */
  improveBudgetTurns?: number;
  /** `--improve-budget-time`: max accumulated wall clock per side, in ms (default 300000). */
  improveBudgetTime?: number;
  /** `--improve-budget-tokens`: max accumulated tokens per side; only reported usage counts. */
  improveBudgetTokens?: number;
  cwd?: string;
  modelConfig?: string;
  /** `--model`: the model this run uses, overriding the configured one. */
  model?: string;
  /** `--fallback-models`: comma-separated fallback chain for transient failures. */
  fallbackModels?: string[];
  /** `--mcp-config`: comma-separated stdio MCP config files, later files winning. */
  mcpConfig?: string[];
  /** `--mcp-sampling`: allow MCP servers to call the session model via sampling/createMessage. */
  mcpSampling?: boolean;
  /** `doctor --acp`: also spawn `auriga acp` and complete a handshake. */
  acpCheck?: boolean;
  mock?: boolean;
  verify?: string;
}

function parseIntArg(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export type OutputFormat = "text" | "json" | "stream-json";
const OUTPUT_FORMATS: readonly OutputFormat[] = ["text", "json", "stream-json"];

export type InputFormat = "text" | "stream-json";
const INPUT_FORMATS: readonly InputFormat[] = ["text", "stream-json"];

export type Subcommand = "doctor" | "acp" | "update" | "auth" | "stats" | "trace" | "sessions" | "history" | "regression" | "plan" | "checkpoint";
const SUBCOMMANDS: readonly Subcommand[] = ["doctor", "acp", "update", "auth", "stats", "trace", "sessions", "history", "regression", "plan", "checkpoint"];

/** Flags that consume the next token, so a value is never mistaken for a subcommand. */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--max-turns",
  "--max-output-tokens",
  "--tool-timeout",
  "--log-file",
  "--session-id",
  "--prompt-file",
  "--eval-set",
  "--eval",
  "--eval-repo",
  "--eval-timeout",
  "--eval-retries",
  "--eval-runs",
  "--eval-link",
  "--eval-out",
  "--eval-compare",
  "--eval-history",
  "--eval-memory-ab",
  "--strategy",
  "--improve-proposal",
  "--improve-pipeline",
  "--pipeline-file",
  "--strategy-rollback",
  "--pipeline-rollback",
  "--improve-budget-runs",
  "--improve-budget-turns",
  "--improve-budget-time",
  "--improve-budget-tokens",
  "--compress",
  "--repo-map-tokens",
  "--repo-map-symbols",
  "--lsp-config",
  "--context-window",
  "--skills",
  "--danger-level",
  "--memory-file",
  "--log-dir",
  "--out",
  "--apply",
  "--memory-rollback",
  "--model-config",
  "--model",
  "--fallback-models",
  "--input-format",
  "--append-system-prompt",
  "--mcp-config",
  "--verify",
  "--output-format",
  "--permission-mode",
  "--context-window",
  "--backend",
  "--sandbox",
  "--since",
  "--project",
  "--failure",
  "--at",
  "-C",
  "--cwd",
]);

/**
 * A subcommand only counts when it is the first token that does not start with
 * `-`; anything else in that position is the goal. The token is removed from
 * the argv the option loop parses.
 */
function takeSubcommand(argv: string[]): { command?: Subcommand; argv: string[] } {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") break;
    if (token.startsWith("-")) {
      if (VALUE_FLAGS.has(token)) i++;
      continue;
    }
    if (!(SUBCOMMANDS as readonly string[]).includes(token)) return { argv };
    return { command: token as Subcommand, argv: [...argv.slice(0, i), ...argv.slice(i + 1)] };
  }
  return { argv };
}



/** Ordinary CLI sessions and ACP enable LSP diagnostics by default. */
export function effectiveLsp(args: Pick<CliArgs, "noLsp">): boolean {
  return !args.noLsp;
}

/**
 * Ordinary CLI sessions and ACP enable the repository map by default; eval and
 * improve lanes keep their explicit opt-in settings for reproducible baselines.
 */
export function effectiveRepoMap(
  args: Pick<CliArgs, "repoMap" | "noRepoMap">,
): RepoMapOptions | undefined {
  if (args.noRepoMap) return undefined;
  return args.repoMap ?? {};
}

/** Parse the CLI argv into typed options (split out for unit testing). */
export function parseArgs(argv: string[]): CliArgs {
  const { command, argv: optionArgv } = takeSubcommand(argv);
  let nonInteractive = false;
  let improve = false;
  let dream = false;
  let version = false;
  let help = false;
  let json = false;
  let outputFormat: OutputFormat | undefined;
  let inputFormat: InputFormat | undefined;
  let appendSystemPrompt: string | undefined;
  let usageError: string | undefined;
  let progress = false;
  let quiet = false;
  let verbose = false;
  let unknownOption: string | undefined;
  let maxTurns = 50;
  let maxOutputTokens = 8000;
  let toolTimeoutMs: number | undefined;
  let logFile: string | undefined;
  let sessionId: string | undefined;
  let promptFile = ".auriga/prompt.json";
  let pipelineFile = ".auriga/pipeline.json";
  let evalSet: string | undefined;
  let evalPath: string | undefined;
  let evalRepo: string | undefined;
  let evalTimeout: number | undefined;
  let evalRetries: number | undefined;
  let evalRuns: number | undefined;
  let evalLinkDirs: string[] | undefined;
  let evalOut: string | undefined;
  let evalCompare: string | undefined;
  let evalMemoryAb: string | undefined;
  let evalHistory: string | undefined;
  let strategy: string | undefined;
  let compress: number | undefined;
  let repoMap: RepoMapOptions | undefined;
  let noRepoMap = false;
  let lsp = false;
  let noLsp = false;
  let lspConfig: string | undefined;
  let planMode = false;
  let since: string | undefined;
  let project: string | undefined;
  let failure: string | undefined;
  let at: number | undefined;
  let contextWindow: number | undefined;
  let noBudget = false;
  let backendChoice: "local" | "sandbox" | undefined;
  let sandboxMode: "off" | "workspace" | "strict" | undefined;
  let sandboxNetwork = false;
  let sandboxLoopback = false;
  let sandboxReadIsolation = false;
  let resume = false;
  let resumeId: string | undefined;
  let continueLast = false;
  let skillDirs: string[] | undefined;
  let dangerLevel: number | undefined;
  let skipPermissions = false;
  let permissionMode: "default" | "bypassPermissions" | undefined;
  let memoryFile: string | undefined;
  let noMemory = false;
  let logDir: string | undefined;
  let out: string | undefined;
  let apply: string | undefined;
  let memoryRollback: string | undefined;
  let strategyRollback: string | undefined;
  let pipelineRollback: string | undefined;
  let improveProposal: "prompt" | "strategy" | undefined;
  let improvePipeline: string | undefined;
  let improveBudgetRuns: number | undefined;
  let improveBudgetTurns: number | undefined;
  let improveBudgetTime: number | undefined;
  let improveBudgetTokens: number | undefined;
  let cwd: string | undefined;
  let modelConfig: string | undefined;
  let fallbackModels: string[] | undefined;
  let model: string | undefined;
  let mcpConfig: string[] | undefined;
  let mcpSampling = false;
  let acpCheck = false;
  let mock = false;
  let verify: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < optionArgv.length; i++) {
    const a = optionArgv[i]!;
    if (a === "--") {
      // Everything after the separator is prompt text, never an option.
      rest.push(...optionArgv.slice(i + 1));
      break;
    }
    if (a === "-p" || a === "--print") nonInteractive = true;
    else if (a === "--improve") improve = true;
    else if (a === "--dream") dream = true;
    else if (a === "--version") version = true;
    else if (a === "-h" || a === "--help") help = true;
    else if (a === "--json") json = true;
    else if (a === "--output-format") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--output-format requires a value: text | json | stream-json";
      else if ((OUTPUT_FORMATS as readonly string[]).includes(value)) outputFormat = value as OutputFormat;
      else usageError ??= `--output-format: unknown value "${value}" (expected text | json | stream-json)`;
    }
    else if (a === "--input-format") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--input-format requires a value: text | stream-json";
      else if ((INPUT_FORMATS as readonly string[]).includes(value)) inputFormat = value as InputFormat;
      else usageError ??= `--input-format: unknown value "${value}" (expected text | stream-json)`;
    }
    else if (a === "--append-system-prompt") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--append-system-prompt requires a value";
      else appendSystemPrompt = value;
    }
    else if (a === "--progress") progress = true;
    else if (a === "--quiet") quiet = true;
    else if (a === "--verbose") verbose = true;
    else if (a === "--max-turns") maxTurns = parseIntArg(optionArgv[++i], 50);
    else if (a === "--max-output-tokens") maxOutputTokens = parseIntArg(optionArgv[++i], 8000);
    else if (a === "--tool-timeout") {
      const raw = optionArgv[++i];
      const value = Number(raw);
      if (raw === undefined) usageError ??= "--tool-timeout requires a value: a non-negative integer in milliseconds";
      else if (!Number.isInteger(value) || value < 0) usageError ??= `--tool-timeout: expected a non-negative integer, got "${raw}"`;
      else toolTimeoutMs = value;
    }
    else if (a === "--log-file") logFile = optionArgv[++i];
    else if (a === "--session-id") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--session-id requires a value: a UUID";
      else sessionId = value;
    }
    else if (a === "--prompt-file") promptFile = optionArgv[++i] ?? promptFile;
    else if (a === "--eval-set") evalSet = optionArgv[++i];
    else if (a === "--eval") evalPath = optionArgv[++i];
    else if (a === "--eval-repo") evalRepo = optionArgv[++i];
    else if (a === "--eval-timeout") { const v = parseIntArg(optionArgv[++i], 0); if (v > 0) evalTimeout = v; }
    else if (a === "--eval-retries") { const v = Number(optionArgv[++i]); if (Number.isInteger(v) && v >= 0) evalRetries = v; }
    else if (a === "--eval-runs") { const v = Number(optionArgv[++i]); if (Number.isInteger(v) && v >= 1) evalRuns = v; }
    else if (a === "--eval-link") evalLinkDirs = (optionArgv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--eval-out") evalOut = optionArgv[++i];
    else if (a === "--eval-compare") evalCompare = optionArgv[++i];
    else if (a === "--eval-memory-ab") evalMemoryAb = optionArgv[++i];
    else if (a === "--eval-history") evalHistory = optionArgv[++i];
    else if (a === "--strategy") strategy = optionArgv[++i];
    else if (a === "--improve-proposal") {
      const value = optionArgv[++i];
      if (value === "prompt" || value === "strategy") improveProposal = value;
      else usageError ??= `--improve-proposal: expected prompt | strategy${value !== undefined ? `, got "${value}"` : ""}`;
    }
    else if (a === "--improve-pipeline") {
      const value = optionArgv[++i];
      if (value === undefined || value.length === 0) usageError ??= "--improve-pipeline requires a value: a JS module path";
      else improvePipeline = value;
    }
    else if (a === "--pipeline-file") pipelineFile = optionArgv[++i] ?? pipelineFile;
    else if (a === "--improve-budget-runs" || a === "--improve-budget-turns" || a === "--improve-budget-time" || a === "--improve-budget-tokens") {
      // A budget flag that is silently ignored would weaken the hard stop, so a
      // bad value is a usage error instead of a fallback to the default.
      const raw = optionArgv[++i];
      const value = Number(raw);
      if (raw === undefined) usageError ??= `${a} requires a value: a positive integer`;
      else if (!Number.isInteger(value) || value < 1) usageError ??= `${a}: expected a positive integer, got "${raw}"`;
      else if (a === "--improve-budget-runs") improveBudgetRuns = value;
      else if (a === "--improve-budget-turns") improveBudgetTurns = value;
      else if (a === "--improve-budget-time") improveBudgetTime = value;
      else improveBudgetTokens = value;
    }
    else if (a === "--strategy-rollback") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--strategy-rollback requires a value: a strategy version number";
      else strategyRollback = value;
    }
    else if (a === "--pipeline-rollback") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--pipeline-rollback requires a value: a pipeline version number";
      else pipelineRollback = value;
    }
    else if (a === "--compress") { const v = parseIntArg(optionArgv[++i], 0); if (v > 0) compress = v; }
    else if (a === "--repo-map") repoMap ??= {};
    else if (a === "--no-repo-map") noRepoMap = true;
    else if (a === "--lsp") lsp = true;
    else if (a === "--no-lsp") noLsp = true;
    else if (a === "--lsp-config") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--lsp-config requires a value: a JSON file";
      else {
        lspConfig = value;
        lsp = true;
      }
    }
    else if (a === "--plan") planMode = true;
    else if (a === "--repo-map-tokens" || a === "--repo-map-symbols") {
      const raw = optionArgv[++i];
      const value = Number(raw);
      if (raw === undefined) usageError ??= `${a} requires a value: a positive integer`;
      else if (!Number.isInteger(value) || value < 1) usageError ??= `${a}: expected a positive integer, got "${raw}"`;
      else {
        repoMap ??= {};
        if (a === "--repo-map-tokens") repoMap.maxTokens = value;
        else repoMap.maxSymbols = value;
      }
    }
    else if (a === "--context-window") { const v = parseIntArg(optionArgv[++i], 0); if (v > 0) contextWindow = v; }
    else if (a === "--no-budget") noBudget = true;
    else if (a === "--project") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--project requires a directory";
      else project = value;
    }
    else if (a === "--failure") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--failure requires a category: permission, tool, model, verify, budget, termination, or any";
      else failure = value;
    }
    else if (a === "--at") {
      const value = optionArgv[++i];
      const parsed = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN;
      if (value === undefined || !Number.isInteger(parsed) || parsed < 1) {
        usageError ??= "--at: expected a positive integer line number";
      } else {
        at = parsed;
      }
    }
    else if (a === "--backend") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--backend requires a value: local | sandbox";
      else if (value === "local" || value === "sandbox") backendChoice = value;
      else usageError ??= `--backend: unknown value "${value}" (expected local | sandbox)`;
    }
    else if (a === "--sandbox") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--sandbox requires a value: off | workspace | strict";
      else if (value === "off" || value === "workspace" || value === "strict") sandboxMode = value;
      else usageError ??= `--sandbox: unknown value "${value}" (expected off | workspace | strict)`;
    }
    else if (a === "--sandbox-network") sandboxNetwork = true;
    else if (a === "--sandbox-loopback") sandboxLoopback = true;
    else if (a === "--sandbox-read-isolation") sandboxReadIsolation = true;
    else if (a === "--since") since = optionArgv[++i];
    else if (a === "--resume") {
      // A UUID right after --resume is a session id; any other token keeps the
      // old valueless form and stays part of the goal.
      const next = optionArgv[i + 1];
      if (next !== undefined && isSessionId(next)) {
        resumeId = next;
        i++;
      } else resume = true;
    }
    else if (a === "--continue") continueLast = true;
    else if (a === "--skills") skillDirs = (optionArgv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--danger-level") {
      const value = Number(optionArgv[++i]);
      dangerLevel = Number.isInteger(value) && value >= 0 && value <= 3 ? value : 3;
    }
    else if (a === "--dangerously-skip-permissions") skipPermissions = true;
    else if (a === "--permission-mode") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--permission-mode requires a value: default | bypassPermissions";
      else if (value === "default" || value === "bypassPermissions") permissionMode = value;
      else usageError ??= `--permission-mode: unknown value "${value}" (expected default | bypassPermissions)`;
    }
    else if (a === "--memory-file") memoryFile = optionArgv[++i];
    else if (a === "--no-memory") noMemory = true;
    else if (a === "--log-dir") logDir = optionArgv[++i];
    else if (a === "--out") out = optionArgv[++i];
    else if (a === "--apply") apply = optionArgv[++i];
    else if (a === "--memory-rollback") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--memory-rollback requires a value: a snapshot path or filename";
      else memoryRollback = value;
    }
    else if (a === "--model-config") modelConfig = optionArgv[++i];
    else if (a === "--model") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--model requires a value: a model alias or code";
      else model = value;
    }
    else if (a === "--fallback-models") {
      const value = optionArgv[++i];
      const parsed = value?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
      if (value === undefined || parsed.length === 0) {
        usageError ??= "--fallback-models requires a comma-separated list of models";
      } else {
        fallbackModels = parsed;
      }
    }
    else if (a === "--mcp-config") {
      const value = optionArgv[++i];
      if (value === undefined) usageError ??= "--mcp-config requires a value: a comma-separated list of files";
      else mcpConfig = value.split(",").map((s) => s.trim()).filter(Boolean);
    }
    else if (a === "--mcp-sampling") mcpSampling = true;
    else if (a === "--acp") acpCheck = true;
    else if (a === "--mock") mock = true;
    else if (a === "--verify") verify = optionArgv[++i];
    else if (a === "-C" || a === "--cwd") cwd = optionArgv[++i];
    else if (a.startsWith("-")) unknownOption = a;
    else rest.push(a);
  }
  // Bypassing confirmations always means D3, whatever --danger-level said.
  if (skipPermissions || permissionMode === "bypassPermissions") dangerLevel = 3;
  if (backendChoice === "sandbox" && sandboxMode === "off") {
    usageError ??= "--backend sandbox conflicts with --sandbox off";
  }
  if (backendChoice === "local" && (sandboxMode === "workspace" || sandboxMode === "strict")) {
    usageError ??= `--backend local conflicts with --sandbox ${sandboxMode}`;
  }
  const sandboxChosen = backendChoice === "sandbox" || sandboxMode === "workspace" || sandboxMode === "strict";
  if (sandboxReadIsolation && !sandboxChosen) {
    usageError ??= "--sandbox-read-isolation requires the sandbox execution backend";
  }
  if (sandboxLoopback && !sandboxChosen) {
    usageError ??= "--sandbox-loopback requires the sandbox execution backend";
  }
  if (noRepoMap && repoMap !== undefined) {
    usageError ??= "--repo-map and --no-repo-map conflict";
  }
  if (noLsp && (lsp || lspConfig !== undefined)) {
    usageError ??= "--lsp and --no-lsp conflict";
  }

  const args: CliArgs = { goal: rest.join(" "), nonInteractive, improve, dream, version, help, json, progress, quiet, verbose, maxTurns, maxOutputTokens, promptFile, pipelineFile };
  if (unknownOption !== undefined) args.unknownOption = unknownOption;
  if (command !== undefined) args.command = command;
  if (outputFormat !== undefined) args.outputFormat = outputFormat;
  if (inputFormat !== undefined) args.inputFormat = inputFormat;
  if (appendSystemPrompt !== undefined) args.appendSystemPrompt = appendSystemPrompt;
  if (usageError !== undefined) args.usageError = usageError;
  if (toolTimeoutMs !== undefined) args.toolTimeoutMs = toolTimeoutMs;
  if (logFile !== undefined) args.logFile = logFile;
  if (sessionId !== undefined) args.sessionId = sessionId;
  if (evalSet !== undefined) args.evalSet = evalSet;
  if (evalPath !== undefined) args.eval = evalPath;
  if (evalRepo !== undefined) args.evalRepo = evalRepo;
  if (evalTimeout !== undefined) args.evalTimeout = evalTimeout;
  if (evalRetries !== undefined) args.evalRetries = evalRetries;
  if (evalRuns !== undefined) args.evalRuns = evalRuns;
  if (evalLinkDirs !== undefined) args.evalLinkDirs = evalLinkDirs;
  if (evalOut !== undefined) args.evalOut = evalOut;
  if (evalCompare !== undefined) args.evalCompare = evalCompare;
  if (evalMemoryAb !== undefined) args.evalMemoryAb = evalMemoryAb;
  if (evalHistory !== undefined) args.evalHistory = evalHistory;
  if (strategy !== undefined) args.strategy = strategy;
  if (improveProposal !== undefined) args.improveProposal = improveProposal;
  if (improvePipeline !== undefined) args.improvePipeline = improvePipeline;
  if (strategyRollback !== undefined) args.strategyRollback = strategyRollback;
  if (pipelineRollback !== undefined) args.pipelineRollback = pipelineRollback;
  if (improveBudgetRuns !== undefined) args.improveBudgetRuns = improveBudgetRuns;
  if (improveBudgetTurns !== undefined) args.improveBudgetTurns = improveBudgetTurns;
  if (improveBudgetTime !== undefined) args.improveBudgetTime = improveBudgetTime;
  if (improveBudgetTokens !== undefined) args.improveBudgetTokens = improveBudgetTokens;
  if (compress !== undefined) args.compress = compress;
  if (repoMap !== undefined) args.repoMap = repoMap;
  if (noRepoMap) args.noRepoMap = true;
  if (lsp) args.lsp = true;
  if (noLsp) args.noLsp = true;
  if (lspConfig !== undefined) args.lspConfig = lspConfig;
  if (planMode) args.planMode = true;
  if (since !== undefined) args.since = since;
  if (project !== undefined) args.project = project;
  if (failure !== undefined) args.failure = failure;
  if (at !== undefined) args.at = at;
  if (contextWindow !== undefined) args.contextWindow = contextWindow;
  if (noBudget) args.noBudget = true;
  if (backendChoice !== undefined) args.backend = backendChoice;
  if (sandboxMode !== undefined) args.sandbox = sandboxMode;
  if (sandboxNetwork) args.sandboxNetwork = true;
  if (sandboxLoopback) args.sandboxLoopback = true;
  if (sandboxReadIsolation) args.sandboxReadIsolation = true;
  if (resume) args.resume = true;
  if (resumeId !== undefined) args.resumeId = resumeId;
  if (continueLast) args.continueLast = true;
  if (skillDirs !== undefined) args.skillDirs = skillDirs;
  if (dangerLevel !== undefined) args.dangerLevel = dangerLevel;
  if (memoryFile !== undefined) args.memoryFile = memoryFile;
  if (noMemory) args.noMemory = true;
  if (logDir !== undefined) args.logDir = logDir;
  if (out !== undefined) args.out = out;
  if (apply !== undefined) args.apply = apply;
  if (memoryRollback !== undefined) args.memoryRollback = memoryRollback;
  if (cwd !== undefined) args.cwd = cwd;
  if (modelConfig !== undefined) args.modelConfig = modelConfig;
  if (model !== undefined) args.model = model;
  if (fallbackModels !== undefined) args.fallbackModels = fallbackModels;
  if (mcpConfig !== undefined) args.mcpConfig = mcpConfig;
  if (mcpSampling) args.mcpSampling = true;
  if (acpCheck) args.acpCheck = true;
  if (mock) args.mock = true;
  if (verify !== undefined) args.verify = verify;
  return args;
}
