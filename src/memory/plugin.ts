import type { Plugin } from "../plugin/types.js";
import type { SemanticMemoryStore } from "./semantic-store.js";
import { makeReadMemoryTool } from "./read-memory.js";
import { makeMemoryNoteTool } from "./note.js";

/**
 * Memory plugin: registers read_memory (D0) and memory_note (D1) through the
 * same registerTool path as built-ins, Skills, and MCP tools. memory_note can
 * only write `unverified`; Dream remains the only writer of `active` entries
 * after a human gate (ADR-0007 / ADR-0010).
 */
export function makeMemoryPlugin(store: SemanticMemoryStore): Plugin {
  return {
    name: "memory",
    version: "0.2.0",
    register(host) {
      host.registerTool(makeReadMemoryTool(store));
      host.registerTool(makeMemoryNoteTool(store));
    },
  };
}
