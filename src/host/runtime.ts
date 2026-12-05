import { FullReplayAssembler, SYSTEM_PROMPT, type ContextAssembler, type SessionConfig } from "../session.js";
import { composeSystemPrompt } from "../context/system-prompt.js";
import { MapToolRegistry } from "../tools/registry.js";
import { DefaultToolExecutor } from "../tools/executor.js";
import { MapPluginHost } from "../plugin/host.js";
import { registerPlugins } from "../plugin/load.js";
import { builtinToolsPlugin } from "../plugins/builtin-tools.js";
import { makeSkillPlugin } from "../skill/plugin.js";
import { makeMemoryPlugin } from "../memory/plugin.js";
import { DangerLevelPermission } from "../permission/danger-level.js";
import { CompressingAssembler } from "../context/compression.js";
import { ModelSummarizer } from "../model/summarizer.js";
import type { ModelAdapter } from "../model/adapter.js";
import type { SemanticMemoryStore } from "../memory/semantic-store.js";
import type { Skill } from "../skill/types.js";
import type { DangerLevel, Permission } from "../types.js";

export interface RegistryOptions {
  skills?: Skill[];
  memory?: SemanticMemoryStore;
}

/**
 * One registry per session. A host runs several sessions in one process, and
 * each brings its own MCP servers and permission memory, so the registry
 * cannot be a process-wide singleton.
 */
export function buildRegistry(options: RegistryOptions = {}): MapToolRegistry {
  const registry = new MapToolRegistry();
  const host = new MapPluginHost(registry);
  const plugins = [builtinToolsPlugin];
  if (options.skills && options.skills.length > 0) plugins.push(makeSkillPlugin(options.skills));
  if (options.memory) plugins.push(makeMemoryPlugin(options.memory));
  registerPlugins(plugins, host);
  return registry;
}

export interface RuntimeOptions extends RegistryOptions {
  cwd: string;
  maxTurns: number;
  maxOutputTokens: number;
  dangerLevel: DangerLevel;
  model: ModelAdapter;
  /** Versioned prompt in force for this session; defaults to the built-in one. */
  systemPrompt?: string;
  /** `AGENTS.md` text for this workspace, placed above the versioned prompt. */
  agentsMd?: string;
  /** What the host appends (`--append-system-prompt`, an ACP client's prompt). */
  appendSystemPrompt?: string;
  /** Ask the host instead of the danger-level threshold (ACP does this). */
  permission?: Permission;
  /** Summarise once the conversation passes this many messages; off by default. */
  compress?: number;
}

export interface Runtime {
  config: SessionConfig;
  registry: MapToolRegistry;
  permission: Permission;
  executor: DefaultToolExecutor;
  assembler: ContextAssembler;
  model: ModelAdapter;
}

/**
 * Everything one session needs to drive the kernel, built in one place so the
 * CLI and the ACP server cannot drift apart. The loop itself is untouched: this
 * only assembles the deps it already takes.
 */
export function buildRuntime(options: RuntimeOptions): Runtime {
  const config: SessionConfig = {
    cwd: options.cwd,
    maxTurns: options.maxTurns,
    maxOutputTokens: options.maxOutputTokens,
  };
  const registry = buildRegistry({
    ...(options.skills ? { skills: options.skills } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
  });
  const permission = options.permission ?? new DangerLevelPermission(options.dangerLevel);
  const base = new FullReplayAssembler(
    composeSystemPrompt({
      base: options.systemPrompt ?? SYSTEM_PROMPT,
      ...(options.agentsMd !== undefined ? { agentsMd: options.agentsMd } : {}),
      ...(options.appendSystemPrompt !== undefined ? { appended: options.appendSystemPrompt } : {}),
    }),
    options.skills ?? [],
  );
  const assembler =
    options.compress !== undefined && options.compress > 0
      ? new CompressingAssembler(base, {
          maxMessages: options.compress,
          keepMessages: Math.max(1, Math.floor(options.compress / 2)),
          summarizer: new ModelSummarizer(options.model),
        })
      : base;

  return {
    config,
    registry,
    permission,
    executor: new DefaultToolExecutor(registry, config.maxOutputTokens, permission),
    assembler,
    model: options.model,
  };
}
