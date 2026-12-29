import type { Tool } from "../types.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { Hook, PluginHost } from "./types.js";

/** In-memory plugin host: tools go into the registry, hooks are collected. */
export class MapPluginHost implements PluginHost {
  private registry: ToolRegistry;
  private hookList: Hook[] = [];

  constructor(registry: ToolRegistry) {
    this.registry = registry;
  }

  registerTool(tool: Tool): void {
    this.registry.register(tool);
  }

  unregisterTool(name: string): boolean {
    return this.registry.unregister?.(name) ?? false;
  }

  registerHook(hook: Hook): void {
    this.hookList.push(hook);
  }

  hasTool(name: string): boolean {
    return this.registry.get(name) !== undefined;
  }

  hooks(): Hook[] {
    return [...this.hookList];
  }
}
