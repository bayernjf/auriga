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
import { RepoMapAssembler } from "../context/repo-map-assembler.js";
import type { RepoMapOptions } from "../context/repo-map.js";
import { ModelSummarizer } from "../model/summarizer.js";
import type { ModelAdapter } from "../model/adapter.js";
import type { SemanticMemoryStore } from "../memory/semantic-store.js";
import type { Skill } from "../skill/types.js";
import type { DangerLevel, Permission } from "../types.js";
import type { Hook, Plugin } from "../plugin/types.js";
import type { HostHooks } from "./hooks/types.js";
import type { SandboxOptions } from "../tools/sandbox.js";
import { SandboxBackend, createExecutionBackend, type ConfiguredBackendKind, type ExecutionBackend } from "../execution/index.js";

export interface RegistryOptions {
  skills?: Skill[];
  memory?: SemanticMemoryStore;
  /** Extra plugins; built-ins, Skills and memory are always registered first. */
  plugins?: Plugin[];
}

/**
 * One registry per session. A host runs several sessions in one process, and
 * each brings its own MCP servers and permission memory, so the registry
 * cannot be a process-wide singleton.
 */
interface RegistryAssembly {
  registry: MapToolRegistry;
  hooks: Hook[];
}

function assembleRegistry(options: RegistryOptions = {}): RegistryAssembly {
  const registry = new MapToolRegistry();
  const host = new MapPluginHost(registry);
  const plugins = [builtinToolsPlugin, ...(options.plugins ?? [])];
  if (options.skills && options.skills.length > 0) plugins.push(makeSkillPlugin(options.skills));
  if (options.memory) plugins.push(makeMemoryPlugin(options.memory));
  registerPlugins(plugins, host);
  return { registry, hooks: host.hooks() };
}

export function buildRegistry(options: RegistryOptions = {}): MapToolRegistry {
  return assembleRegistry(options).registry;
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
  /**
   * Rendered memory index (design 14 §5.1), placed after AGENTS.md and before
   * `appendSystemPrompt`. Empty store → omit, so the prompt keeps zero extra bytes.
   */
  memoryIndex?: string;
  /** What the host appends (`--append-system-prompt`, an ACP client's prompt). */
  appendSystemPrompt?: string;
  /** Ask the host instead of the danger-level threshold (ACP does this). */
  permission?: Permission;
  /** Summarise once the conversation passes this many messages; off by default. */
  compress?: number;
  /** Opt-in repository symbol index, ranked for each turn's latest user goal. */
  repoMap?: RepoMapOptions;
  /** Context window of the model; enables the pre-request token budget when set. */
  contextWindowTokens?: number;
  /** Opt-in workspace sandbox for run_shell (`--sandbox workspace`). */
  sandbox?: SandboxOptions;
  /** Execution backend selector (AU-91): local (default) or sandbox. */
  backend?: ConfiguredBackendKind;
  /** Host lifecycle hooks (settings.json); passed to the tool executor. */
  hostHooks?: HostHooks;
  /** Executor-level per-tool timeout in milliseconds (default 120000; 0 disables). */
  toolTimeoutMs?: number;
}

export interface Runtime {
  config: SessionConfig;
  registry: MapToolRegistry;
  permission: Permission;
  executor: DefaultToolExecutor;
  assembler: ContextAssembler;
  model: ModelAdapter;
  /** Plugin hooks collected by the registry; the loop must receive these. */
  hooks: Hook[];
  /** Host lifecycle hooks, shared with the executor. */
  hostHooks?: HostHooks;
  /** Execution backend built for this session. */
  backend: ExecutionBackend;
}

/**
 * Everything one session needs to drive the kernel, built in one place so the
 * CLI and the ACP server cannot drift apart. The loop itself is untouched: this
 * only assembles the deps it already takes.
 */
export function buildRuntime(options: RuntimeOptions): Runtime {
  const backend = createExecutionBackend({
    workspaceRoot: options.cwd,
    ...(options.backend !== undefined ? { backend: options.backend } : {}),
    ...(options.sandbox !== undefined ? { sandbox: options.sandbox } : {}),
  });
  const effectiveSandbox =
    options.sandbox ??
    (backend.capabilities.kind === "sandbox"
      ? {
          mode: "workspace" as const,
          allowNetwork: backend.capabilities.network === "allowed",
          ...(backend instanceof SandboxBackend && backend.isolateReads ? { isolateReads: true } : {}),
        }
      : undefined);
  const config: SessionConfig = {
    cwd: options.cwd,
    maxTurns: options.maxTurns,
    maxOutputTokens: options.maxOutputTokens,
    ...(options.contextWindowTokens !== undefined ? { contextWindowTokens: options.contextWindowTokens } : {}),
    ...(effectiveSandbox !== undefined ? { sandbox: effectiveSandbox } : {}),
  };
  const { registry, hooks } = assembleRegistry({
    ...(options.skills ? { skills: options.skills } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
    ...(options.plugins ? { plugins: options.plugins } : {}),
  });
  const permission = options.permission ?? new DangerLevelPermission(options.dangerLevel);
  const base = new FullReplayAssembler(
    composeSystemPrompt({
      base: options.systemPrompt ?? SYSTEM_PROMPT,
      ...(options.agentsMd !== undefined ? { agentsMd: options.agentsMd } : {}),
      ...(options.memoryIndex !== undefined ? { memoryIndex: options.memoryIndex } : {}),
      ...(options.appendSystemPrompt !== undefined ? { appended: options.appendSystemPrompt } : {}),
    }),
    options.skills ?? [],
  );
  const historyAssembler =
    options.compress !== undefined && options.compress > 0
      ? new CompressingAssembler(base, {
          maxMessages: options.compress,
          keepMessages: Math.max(1, Math.floor(options.compress / 2)),
          summarizer: new ModelSummarizer(options.model),
        })
      : base;
  const assembler = options.repoMap
    ? new RepoMapAssembler(historyAssembler, options.cwd, options.repoMap)
    : historyAssembler;

  return {
    config,
    registry,
    permission,
    executor: new DefaultToolExecutor(
      registry,
      config.maxOutputTokens,
      permission,
      options.hostHooks,
      options.toolTimeoutMs,
    ),
    assembler,
    model: options.model,
    hooks,
    backend,
    ...(options.hostHooks ? { hostHooks: options.hostHooks } : {}),
  };
}
