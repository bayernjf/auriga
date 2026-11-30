#!/usr/bin/env node
import { runAgentLoop } from "./loop/loop.js";
import { FullReplayAssembler, type SessionConfig } from "./session.js";
import { MapToolRegistry } from "./tools/registry.js";
import { DefaultToolExecutor } from "./tools/executor.js";
import { readFileTool } from "./tools/builtin/read-file.js";
import { writeFileTool } from "./tools/builtin/write-file.js";
import { runShellTool } from "./tools/builtin/run-shell.js";
import { MockAdapter } from "./model/mock.js";
import { OpenAIAdapter } from "./model/openai.js";
import type { ModelAdapter } from "./model/adapter.js";
import type { Message } from "./types.js";

interface CliArgs {
  goal: string;
  nonInteractive: boolean;
  maxTurns: number;
  maxOutputTokens: number;
}

function parseIntArg(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseArgs(argv: string[]): CliArgs {
  let nonInteractive = false;
  let maxTurns = 50;
  let maxOutputTokens = 8000;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-p" || a === "--print") nonInteractive = true;
    else if (a === "--max-turns") maxTurns = parseIntArg(argv[++i], 50);
    else if (a === "--max-output-tokens") maxOutputTokens = parseIntArg(argv[++i], 8000);
    else rest.push(a);
  }
  return { goal: rest.join(" "), nonInteractive, maxTurns, maxOutputTokens };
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
  const baseUrl = process.env.MODEL_HUB_BASE_URL;
  const apiKey = process.env.MODEL_HUB_API_KEY;
  const modelName = process.env.MODEL_NAME;
  if (baseUrl && apiKey && modelName) {
    return { model: new OpenAIAdapter({ baseUrl, apiKey, model: modelName }), usingMock: false };
  }
  return { model: new MockAdapter(demoScript()), usingMock: true };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.goal) {
    process.stderr.write("usage: auriga [-p] [--max-turns N] [--max-output-tokens N] <goal>\n");
    process.exitCode = 2;
    return;
  }

  const registry = new MapToolRegistry();
  registry.register(readFileTool);
  registry.register(writeFileTool);
  registry.register(runShellTool);

  const config: SessionConfig = { cwd: process.cwd(), maxTurns: args.maxTurns, maxOutputTokens: args.maxOutputTokens };
  const { model, usingMock } = makeModel();

  const term = await runAgentLoop(args.goal, {
    assembler: new FullReplayAssembler(),
    model,
    registry,
    executor: new DefaultToolExecutor(registry, config.maxOutputTokens),
    config,
  });

  if (args.nonInteractive) {
    process.stdout.write(`${term.lastOutput}\n`);
    process.stderr.write(`[${term.reason}] turns=${term.turns}\n`);
  } else {
    if (usingMock) process.stdout.write("[auriga] no model configured — running scripted demo\n");
    process.stdout.write(`\n[${term.reason}] ${term.turns} turn(s)\n${term.lastOutput}\n`);
  }
}

void main();
