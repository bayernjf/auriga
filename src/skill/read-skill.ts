import type { Tool, ToolResult } from "../types.js";
import type { Skill } from "./types.js";

/**
 * Progressive-disclosure layer 2: a built-in tool that loads a Skill's full
 * body on demand, keyed by name. Metadata-only listing stays in the assembler.
 */
export function makeReadSkillTool(skills: Skill[]): Tool {
  return {
    name: "read_skill",
    description: "Load the full instructions of a skill by name.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
    dangerLevel: 0,
    async execute(input: unknown): Promise<ToolResult> {
      const name = (input as { name?: unknown } | null)?.name;
      if (typeof name !== "string") {
        return { ok: false, output: "", truncated: false, error: "name must be a string" };
      }
      const skill = skills.find((s) => s.name === name);
      if (!skill) {
        return { ok: false, output: "", truncated: false, error: `unknown skill: ${name}` };
      }
      return { ok: true, output: skill.body, truncated: false };
    },
  };
}
