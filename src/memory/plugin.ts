import type { Plugin } from "../plugin/types.js";
import type { SemanticMemoryStore } from "./semantic-store.js";
import { makeReadMemoryTool } from "./read-memory.js";

/**
 * Memory plugin: registers read_memory through the same registerTool path as
 * built-ins, Skills, and MCP tools. It only reads the store — Dream is the only
 * writer (ADR-0007), and it always goes through a human gate.
 */
export function makeMemoryPlugin(store: SemanticMemoryStore): Plugin {
  return {
    name: "memory",
    version: "0.1.0",
    register(host) {
      host.registerTool(makeReadMemoryTool(store));
    },
  };
}
