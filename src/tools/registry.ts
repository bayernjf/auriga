import type { Tool } from "../types.js";

export interface ToolRegistry {
  register(tool: Tool): void;
  unregister?(name: string): boolean;
  get(name: string): Tool | undefined;
  list(): Tool[];
  isAllowed(name: string): boolean;
}

/** M1 in-memory registry. Plugin-sourced tools reuse the same interface (ADR-0005). */
export class MapToolRegistry implements ToolRegistry {
  private tools = new Map<string, Tool>();

  register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  isAllowed(name: string): boolean {
    return this.tools.has(name);
  }
}
