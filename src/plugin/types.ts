import type { Message, Termination, Tool } from "../types.js";
import type { SessionConfig } from "../session.js";

/**
 * Plugin system core types (ADR-0005 implementation detail). The loop kernel is
 * a first-class citizen; plugins only contribute tools and hooks without
 * touching the kernel. Contracts are plain TypeScript interfaces now and will
 * be aligned with JSON Schema / MCP when external plugins arrive (ADR-0006).
 */

/** Run-level context passed to lifecycle hooks. */
export interface RunContext {
  config: SessionConfig;
}

/** Turn-level context passed to per-turn lifecycle hooks. */
export interface TurnContext {
  /** 1-based turn number within the run. */
  turns: number;
  /** Messages assembled for this turn (system prompt + history). */
  messages: Message[];
}

/** Lifecycle hooks (ADR-0005): before/after the run and each turn. */
export interface Hook {
  name: string;
  beforeRun?(ctx: RunContext): Promise<void>;
  afterRun?(ctx: RunContext, term: Termination): Promise<void>;
  beforeTurn?(ctx: TurnContext): Promise<void>;
  afterTurn?(ctx: TurnContext): Promise<void>;
}

/** Plugin entry point: declares contributions only, never touches the kernel. */
export interface Plugin {
  name: string;
  version: string;
  register(host: PluginHost): void;
}

/**
 * Host: collects contributions into the registry and hook list. Two of the five
 * extension points land in M1 (tool + hook); model adapter / context assembler /
 * store are added from M2 on.
 */
export interface PluginHost {
  registerTool(tool: Tool): void;
  unregisterTool?(name: string): boolean;
  registerHook(hook: Hook): void;
  /** Whether a tool of this name is already registered; lets a later contributor decline to shadow it. */
  hasTool?(name: string): boolean;
}
