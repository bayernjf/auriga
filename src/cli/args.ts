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
  /** A flag that was given an illegal or missing value; reported as a usage error. */
  usageError?: string;
  progress: boolean;
  quiet: boolean;
  verbose: boolean;
  unknownOption?: string;
  maxTurns: number;
  maxOutputTokens: number;
  logFile?: string;
  promptFile: string;
  evalSet?: string;
  eval?: string;
  evalRepo?: string;
  evalTimeout?: number;
  evalRetries?: number;
  evalRuns?: number;
  evalLinkDirs?: string[];
  evalOut?: string;
  evalCompare?: string;
  strategy?: string;
  compress?: number;
  resume?: boolean;
  skillDirs?: string[];
  dangerLevel?: number;
  memoryFile?: string;
  logDir?: string;
  cwd?: string;
  modelConfig?: string;
  mock?: boolean;
  verify?: string;
}

function parseIntArg(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export type OutputFormat = "text" | "json" | "stream-json";
const OUTPUT_FORMATS: readonly OutputFormat[] = ["text", "json", "stream-json"];

/** Parse the CLI argv into typed options (split out for unit testing). */
export function parseArgs(argv: string[]): CliArgs {
  let nonInteractive = false;
  let improve = false;
  let dream = false;
  let version = false;
  let help = false;
  let json = false;
  let outputFormat: OutputFormat | undefined;
  let usageError: string | undefined;
  let progress = false;
  let quiet = false;
  let verbose = false;
  let unknownOption: string | undefined;
  let maxTurns = 50;
  let maxOutputTokens = 8000;
  let logFile: string | undefined;
  let promptFile = ".auriga/prompt.json";
  let evalSet: string | undefined;
  let evalPath: string | undefined;
  let evalRepo: string | undefined;
  let evalTimeout: number | undefined;
  let evalRetries: number | undefined;
  let evalRuns: number | undefined;
  let evalLinkDirs: string[] | undefined;
  let evalOut: string | undefined;
  let evalCompare: string | undefined;
  let strategy: string | undefined;
  let compress: number | undefined;
  let resume = false;
  let skillDirs: string[] | undefined;
  let dangerLevel: number | undefined;
  let skipPermissions = false;
  let permissionMode: "default" | "bypassPermissions" | undefined;
  let memoryFile: string | undefined;
  let logDir: string | undefined;
  let cwd: string | undefined;
  let modelConfig: string | undefined;
  let mock = false;
  let verify: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      // Everything after the separator is prompt text, never an option.
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (a === "-p" || a === "--print") nonInteractive = true;
    else if (a === "--improve") improve = true;
    else if (a === "--dream") dream = true;
    else if (a === "--version") version = true;
    else if (a === "-h" || a === "--help") help = true;
    else if (a === "--json") json = true;
    else if (a === "--output-format") {
      const value = argv[++i];
      if (value === undefined) usageError ??= "--output-format requires a value: text | json | stream-json";
      else if ((OUTPUT_FORMATS as readonly string[]).includes(value)) outputFormat = value as OutputFormat;
      else usageError ??= `--output-format: unknown value "${value}" (expected text | json | stream-json)`;
    }
    else if (a === "--progress") progress = true;
    else if (a === "--quiet") quiet = true;
    else if (a === "--verbose") verbose = true;
    else if (a === "--max-turns") maxTurns = parseIntArg(argv[++i], 50);
    else if (a === "--max-output-tokens") maxOutputTokens = parseIntArg(argv[++i], 8000);
    else if (a === "--log-file") logFile = argv[++i];
    else if (a === "--prompt-file") promptFile = argv[++i] ?? promptFile;
    else if (a === "--eval-set") evalSet = argv[++i];
    else if (a === "--eval") evalPath = argv[++i];
    else if (a === "--eval-repo") evalRepo = argv[++i];
    else if (a === "--eval-timeout") { const v = parseIntArg(argv[++i], 0); if (v > 0) evalTimeout = v; }
    else if (a === "--eval-retries") { const v = Number(argv[++i]); if (Number.isInteger(v) && v >= 0) evalRetries = v; }
    else if (a === "--eval-runs") { const v = Number(argv[++i]); if (Number.isInteger(v) && v >= 1) evalRuns = v; }
    else if (a === "--eval-link") evalLinkDirs = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--eval-out") evalOut = argv[++i];
    else if (a === "--eval-compare") evalCompare = argv[++i];
    else if (a === "--strategy") strategy = argv[++i];
    else if (a === "--compress") { const v = parseIntArg(argv[++i], 0); if (v > 0) compress = v; }
    else if (a === "--resume") resume = true;
    else if (a === "--skills") skillDirs = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--danger-level") { const v = parseIntArg(argv[++i], 3); dangerLevel = Math.min(3, Math.max(0, Math.floor(v))); }
    else if (a === "--dangerously-skip-permissions") skipPermissions = true;
    else if (a === "--permission-mode") {
      const value = argv[++i];
      if (value === undefined) usageError ??= "--permission-mode requires a value: default | bypassPermissions";
      else if (value === "default" || value === "bypassPermissions") permissionMode = value;
      else usageError ??= `--permission-mode: unknown value "${value}" (expected default | bypassPermissions)`;
    }
    else if (a === "--memory-file") memoryFile = argv[++i];
    else if (a === "--log-dir") logDir = argv[++i];
    else if (a === "--model-config") modelConfig = argv[++i];
    else if (a === "--mock") mock = true;
    else if (a === "--verify") verify = argv[++i];
    else if (a === "-C" || a === "--cwd") cwd = argv[++i];
    else if (a.startsWith("-")) unknownOption = a;
    else rest.push(a);
  }
  // Bypassing confirmations always means D3, whatever --danger-level said.
  if (skipPermissions || permissionMode === "bypassPermissions") dangerLevel = 3;

  const args: CliArgs = { goal: rest.join(" "), nonInteractive, improve, dream, version, help, json, progress, quiet, verbose, maxTurns, maxOutputTokens, promptFile };
  if (unknownOption !== undefined) args.unknownOption = unknownOption;
  if (outputFormat !== undefined) args.outputFormat = outputFormat;
  if (usageError !== undefined) args.usageError = usageError;
  if (logFile !== undefined) args.logFile = logFile;
  if (evalSet !== undefined) args.evalSet = evalSet;
  if (evalPath !== undefined) args.eval = evalPath;
  if (evalRepo !== undefined) args.evalRepo = evalRepo;
  if (evalTimeout !== undefined) args.evalTimeout = evalTimeout;
  if (evalRetries !== undefined) args.evalRetries = evalRetries;
  if (evalRuns !== undefined) args.evalRuns = evalRuns;
  if (evalLinkDirs !== undefined) args.evalLinkDirs = evalLinkDirs;
  if (evalOut !== undefined) args.evalOut = evalOut;
  if (evalCompare !== undefined) args.evalCompare = evalCompare;
  if (strategy !== undefined) args.strategy = strategy;
  if (compress !== undefined) args.compress = compress;
  if (resume) args.resume = true;
  if (skillDirs !== undefined) args.skillDirs = skillDirs;
  if (dangerLevel !== undefined) args.dangerLevel = dangerLevel;
  if (memoryFile !== undefined) args.memoryFile = memoryFile;
  if (logDir !== undefined) args.logDir = logDir;
  if (cwd !== undefined) args.cwd = cwd;
  if (modelConfig !== undefined) args.modelConfig = modelConfig;
  if (mock) args.mock = true;
  if (verify !== undefined) args.verify = verify;
  return args;
}
