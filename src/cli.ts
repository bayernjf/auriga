#!/usr/bin/env node
import { createInterface } from "node:readline";
import { resumeAgentLoop, runAgentLoop, type LoopDeps } from "./loop/loop.js";
import { FullReplayAssembler, type SessionConfig } from "./session.js";
import { MapToolRegistry } from "./tools/registry.js";
import { DefaultToolExecutor } from "./tools/executor.js";
import { MapPluginHost } from "./plugin/host.js";
import { registerPlugins } from "./plugin/load.js";
import { builtinToolsPlugin } from "./plugins/builtin-tools.js";
import { MockAdapter } from "./model/mock.js";
import { OpenAIAdapter } from "./model/openai.js";
import { ModelHubAdapter, type ModelHubConfig } from "./model/hub.js";
import { FileEventLog } from "./log/file-event-log.js";
import { InMemoryEventLog } from "./log/event-log.js";
import { CompressingAssembler } from "./context/compression.js";
import { ModelSummarizer } from "./model/summarizer.js";
import type { ModelAdapter } from "./model/adapter.js";
import type { Message } from "./types.js";
import type { RunCase } from "./eval/runner.js";
import { BASELINE_EVAL_SET } from "./eval/eval-set.js";
import { loadEvalSet } from "./eval/load.js";
import { ModelProposalGenerator } from "./analysis/model-proposal.js";
import type { ImprovementBudget } from "./improvement/budget.js";
import { interactiveReviewer, type Ask } from "./approval/interactive.js";
import { loadPromptFile, savePromptFile } from "./improvement/prompt-store.js";
import { loadStrategyFile, saveStrategyFile } from "./improvement/strategy-store.js";
import { DEFAULT_IMPROVEMENT_STRATEGY } from "./improvement/strategy.js";
import { VersionedStrategy } from "./improvement/versioned-strategy.js";
import { runImprove } from "./cli/improve.js";
import { loadSkills } from "./skill/load.js";
import { makeSkillPlugin } from "./skill/plugin.js";
import type { Skill } from "./skill/types.js";
import { DangerLevelPermission } from "./permission/danger-level.js";
import { SemanticMemoryStore } from "./memory/semantic-store.js";
import { runDream, runDreamBatch, type DreamReviewer } from "./memory/dream.js";
import { makeMemoryPlugin } from "./memory/plugin.js";
import type { DangerLevel } from "./types.js";

interface CliArgs {
  goal: string;
  nonInteractive: boolean;
  improve: boolean;
  dream: boolean;
  maxTurns: number;
  maxOutputTokens: number;
  logFile?: string;
  promptFile: string;
  evalSet?: string;
  strategy?: string;
  compress?: number;
  resume?: boolean;
  skillDirs?: string[];
  dangerLevel?: number;
  memoryFile?: string;
  logDir?: string;
}

function parseIntArg(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseArgs(argv: string[]): CliArgs {
  let nonInteractive = false;
  let improve = false;
  let dream = false;
  let maxTurns = 50;
  let maxOutputTokens = 8000;
  let logFile: string | undefined;
  let promptFile = ".auriga/prompt.json";
  let evalSet: string | undefined;
  let strategy: string | undefined;
  let compress: number | undefined;
  let resume = false;
  let skillDirs: string[] | undefined;
  let dangerLevel: number | undefined;
  let memoryFile: string | undefined;
  let logDir: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-p" || a === "--print") nonInteractive = true;
    else if (a === "--improve") improve = true;
    else if (a === "--dream") dream = true;
    else if (a === "--max-turns") maxTurns = parseIntArg(argv[++i], 50);
    else if (a === "--max-output-tokens") maxOutputTokens = parseIntArg(argv[++i], 8000);
    else if (a === "--log-file") logFile = argv[++i];
    else if (a === "--prompt-file") promptFile = argv[++i] ?? promptFile;
    else if (a === "--eval-set") evalSet = argv[++i];
    else if (a === "--strategy") strategy = argv[++i];
    else if (a === "--compress") { const v = parseIntArg(argv[++i], 0); if (v > 0) compress = v; }
    else if (a === "--resume") resume = true;
    else if (a === "--skills") skillDirs = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--danger-level") { const v = parseIntArg(argv[++i], 3); dangerLevel = Math.min(3, Math.max(0, Math.floor(v))); }
    else if (a === "--memory-file") memoryFile = argv[++i];
    else if (a === "--log-dir") logDir = argv[++i];
    else rest.push(a);
  }
  const args: CliArgs = { goal: rest.join(" "), nonInteractive, improve, dream, maxTurns, maxOutputTokens, promptFile };
  if (logFile !== undefined) args.logFile = logFile;
  if (evalSet !== undefined) args.evalSet = evalSet;
  if (strategy !== undefined) args.strategy = strategy;
  if (compress !== undefined) args.compress = compress;
  if (resume) args.resume = true;
  if (skillDirs !== undefined) args.skillDirs = skillDirs;
  if (dangerLevel !== undefined) args.dangerLevel = dangerLevel;
  if (memoryFile !== undefined) args.memoryFile = memoryFile;
  if (logDir !== undefined) args.logDir = logDir;
  return args;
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

function makeModel(): { model: ModelAdapter; usingMock: boolean } {
  // 1) model-hub catalog (preferred): pull /pub/v1/models then call upstream.
  const hubUrl = process.env.MODEL_HUB_URL;
  const hubToken = process.env.MODEL_HUB_TOKEN;
  if (hubUrl && hubToken) {
    const hubConfig: ModelHubConfig = { hubUrl, hubToken };
    if (process.env.MODEL_NAME) hubConfig.model = process.env.MODEL_NAME;
    return { model: new ModelHubAdapter(hubConfig), usingMock: false };
  }

  // 2) direct OpenAI-compatible upstream (no catalog).
  const baseUrl = process.env.MODEL_HUB_BASE_URL;
  const apiKey = process.env.MODEL_HUB_API_KEY;
  const modelName = process.env.MODEL_NAME;
  if (baseUrl && apiKey && modelName) {
    return { model: new OpenAIAdapter({ baseUrl, apiKey, model: modelName }), usingMock: false };
  }

  // 3) scripted demo.
  return { model: new MockAdapter(demoScript()), usingMock: true };
}

function makeRegistry(skills: Skill[] = [], memory?: SemanticMemoryStore): MapToolRegistry {
  const registry = new MapToolRegistry();
  const host = new MapPluginHost(registry);
  const plugins = [builtinToolsPlugin];
  if (skills.length > 0) plugins.push(makeSkillPlugin(skills));
  if (memory) plugins.push(makeMemoryPlugin(memory));
  registerPlugins(plugins, host);
  return registry;
}

/**
 * Build a RunCase bound to one system-prompt variant. Each eval case runs in its
 * own isolated workspace (runEvalSet), so this only wires loop deps + prompt.
 */
function makeEvalRun(model: ModelAdapter, registry: MapToolRegistry, config: SessionConfig): (systemPrompt: string) => RunCase {
  return (systemPrompt) => async (goal, workspace) => {
    const log = new InMemoryEventLog();
    const started = Date.now();
    const term = await runAgentLoop(goal, {
      assembler: new FullReplayAssembler(systemPrompt),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, config.maxOutputTokens),
      config: { cwd: workspace, maxTurns: config.maxTurns, maxOutputTokens: config.maxOutputTokens },
      log,
    });
    return { term, events: [...log.events], elapsedMs: Date.now() - started };
  };
}

/**
 * Interactive mode: feed lines into a steering queue that the loop drains
 * mid-run, and use any leftover lines as the next follow-up goal. EOF or
 * "exit"/"quit" stops once the queue is empty.
 */
async function runInteractive(initialGoal: string, deps: LoopDeps, usingMock: boolean): Promise<void> {
  const steering: Message[] = [];
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  if (usingMock) process.stdout.write("[auriga] no model configured — running scripted demo\n");
  process.stdout.write("[auriga] type to steer mid-run, a follow-up goal after completion, or 'exit' to quit\n");

  let exiting = false;
  rl.on("line", (line) => {
    const t = line.trim();
    if (!t) return;
    if (t === "exit" || t === "quit") {
      exiting = true;
      return;
    }
    steering.push({ role: "user", content: t });
  });
  rl.on("close", () => {
    exiting = true;
  });

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  try {
    let goal: string | undefined = initialGoal;
    while (true) {
      while (!goal && steering.length === 0 && !exiting) await sleep(30);
      if (!goal && steering.length === 0) break;
      if (!goal) goal = steering.splice(0).map((m) => m.content).join("\n");

      const term = await runAgentLoop(goal, {
        ...deps,
        getSteeringMessages: async () => steering.splice(0),
        onDelta: (text) => process.stdout.write(text),
        onToolStart: (call) => process.stdout.write(`\n→ ${call.name}`),
        onToolSettle: (_call, result) => process.stdout.write(result.ok ? " ✓" : ` ✗ ${result.error ?? ""}`),
      });
      process.stdout.write(`\n[${term.reason}] ${term.turns} turn(s)\n${term.lastOutput}\n`);
      goal = undefined;
    }
  } finally {
    rl.close();
  }
}

const IMPROVE_BUDGET: ImprovementBudget = {
  maxRuns: 20,
  maxTurnsPerRun: 50,
  maxTotalElapsedMs: 5 * 60 * 1000,
};

async function runImproveCommand(args: CliArgs, model: ModelAdapter, registry: MapToolRegistry, usingMock: boolean): Promise<void> {
  if (usingMock) {
    process.stderr.write("--improve requires a real model (MODEL_HUB_URL+MODEL_HUB_TOKEN or MODEL_HUB_BASE_URL+MODEL_HUB_API_KEY+MODEL_NAME): the eval A/B must execute real tool calls.\n");
    process.exitCode = 2;
    return;
  }
  if (!args.logFile) {
    process.stderr.write("--improve requires --log-file PATH (the failed run's event log).\n");
    process.exitCode = 2;
    return;
  }

  const prompt = loadPromptFile(args.promptFile);
  const cases = args.evalSet ? loadEvalSet(args.evalSet) : BASELINE_EVAL_SET;
  const strategy = args.strategy ? loadStrategyFile(args.strategy) : new VersionedStrategy(DEFAULT_IMPROVEMENT_STRATEGY);
  const config: SessionConfig = { cwd: process.cwd(), maxTurns: args.maxTurns, maxOutputTokens: args.maxOutputTokens };
  const makeRun = makeEvalRun(model, registry, config);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask: Ask = (question) => new Promise<string>((resolve) => rl.question(question, (answer) => resolve(answer)));

  try {
    const result = await runImprove({
      logFile: args.logFile,
      prompt,
      strategy,
      propose: new ModelProposalGenerator(model, strategy.current()),
      cases,
      makeRun,
      reviewer: interactiveReviewer(ask),
      budget: IMPROVE_BUDGET,
    });

    if (!result.failure.failed) {
      process.stdout.write(`[improve] no failure to improve: termination reason "${result.failure.reason}"\n`);
      return;
    }

    process.stdout.write(`\n[improve] proposal ${result.proposal?.id ?? ""} ${result.approved ? "approved" : "rejected"}\n`);
    if (result.approved) {
      if (result.proposal?.kind === "strategy") {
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
  if (!args.logFile && !args.logDir) {
    process.stderr.write("--dream requires --log-file PATH or --log-dir DIR (completed session logs).\n");
    process.exitCode = 2;
    return;
  }

  const memoryFile = args.memoryFile ?? ".auriga/memory.jsonl";
  const store = SemanticMemoryStore.load(memoryFile);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const reviewer: DreamReviewer = async (memory) => {
    const answer = await new Promise<string>((resolve) => rl.question(`\n[memory] ${memory}\nKeep? [y/N] `, (a) => resolve(a)));
    const t = answer.trim().toLowerCase();
    return t === "y" || t === "yes";
  };

  try {
    if (args.logDir) {
      const result = await runDreamBatch({ logDir: args.logDir, model, store, reviewer });
      process.stdout.write(`\n[dream] files=${result.files} proposed=${result.proposed} approved=${result.approved} rejected=${result.rejected} → ${memoryFile}\n`);
    } else {
      const result = await runDream({ logFile: args.logFile!, model, store, reviewer });
      process.stdout.write(`\n[dream] proposed=${result.proposed} approved=${result.approved} rejected=${result.rejected} → ${memoryFile}\n`);
    }
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.goal && !args.resume && !args.improve && !args.dream) {
    process.stderr.write("usage: auriga [-p] [--improve --log-file PATH] [--dream --log-file PATH | --log-dir DIR] [--max-turns N] [--max-output-tokens N] [--log-file PATH] [--prompt-file PATH] [--eval-set PATH] [--strategy PATH] [--compress N] [--resume] [--skills DIRS] [--danger-level 0-3] [--memory-file PATH] <goal>\n");
    process.exitCode = 2;
    return;
  }

  const skills: Skill[] = [];
  const skillFailures: { dir: string; error: string }[] = [];
  if (args.skillDirs && args.skillDirs.length > 0) {
    const result = await loadSkills(args.skillDirs);
    skills.push(...result.skills);
    skillFailures.push(...result.failures);
  }
  for (const f of skillFailures) {
    process.stderr.write(`[auriga] skill load failed: ${f.dir} — ${f.error}\n`);
  }

  const memory = !args.dream && args.memoryFile ? SemanticMemoryStore.load(args.memoryFile) : undefined;
  const registry = makeRegistry(skills, memory);
  const config: SessionConfig = { cwd: process.cwd(), maxTurns: args.maxTurns, maxOutputTokens: args.maxOutputTokens };
  const { model, usingMock } = makeModel();

  if (args.improve) {
    await runImproveCommand(args, model, registry, usingMock);
    return;
  }

  if (args.dream) {
    await runDreamCommand(args, model, usingMock);
    return;
  }

  const baseAssembler = new FullReplayAssembler(loadPromptFile(args.promptFile).current(), skills);
  const assembler = args.compress && !usingMock
    ? new CompressingAssembler(baseAssembler, {
        maxMessages: args.compress,
        keepMessages: Math.max(1, Math.floor(args.compress / 2)),
        summarizer: new ModelSummarizer(model),
      })
    : baseAssembler;
  const dangerLevel: DangerLevel = (args.dangerLevel ?? 3) as DangerLevel;
  const deps: LoopDeps = {
    assembler,
    model,
    registry,
    executor: new DefaultToolExecutor(registry, config.maxOutputTokens, new DangerLevelPermission(dangerLevel)),
    config,
  };
  if (args.logFile) deps.log = args.resume ? FileEventLog.load(args.logFile) : FileEventLog.create(args.logFile);

  if (args.nonInteractive) {
    const term = args.resume ? await resumeAgentLoop(deps) : await runAgentLoop(args.goal, deps);
    process.stdout.write(`${term.lastOutput}\n`);
    process.stderr.write(`[${term.reason}] turns=${term.turns}\n`);
    return;
  }

  await runInteractive(args.goal, deps, usingMock);
}

void main();
