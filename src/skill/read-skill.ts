import type { Tool, ToolResult } from "../types.js";
import { readSkillResource } from "./resources.js";
import type { Skill } from "./types.js";

/**
 * Progressive-disclosure layer 2: a built-in tool that loads a Skill's full
 * body on demand, keyed by name. Metadata-only listing stays in the assembler.
 * With `path`, it also reads a package resource under scripts/, references/
 * or assets/ (AU-88), with path traversal and symlink escape rejected.
 */
export function makeReadSkillTool(skills: Skill[]): Tool {
  return {
    name: "read_skill",
    description:
      "Load the full instructions of a skill by name. Optionally pass path to read a resource file inside the skill's scripts/, references/ or assets/ directory.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        path: { type: "string", description: "Optional skill resource path, e.g. references/guide.md." },
      },
      required: ["name"],
    },
    dangerLevel: 0,
    async execute(input: unknown): Promise<ToolResult> {
      const raw = (input as { name?: unknown; path?: unknown } | null) ?? {};
      if (typeof raw.name !== "string") {
        return { ok: false, output: "", truncated: false, error: "name must be a string" };
      }
      if (raw.path !== undefined && typeof raw.path !== "string") {
        return { ok: false, output: "", truncated: false, error: "path must be a string" };
      }
      const skill = skills.find((s) => s.name === raw.name);
      if (!skill) {
        return { ok: false, output: "", truncated: false, error: `unknown skill: ${raw.name}` };
      }
      if (typeof raw.path === "string") {
        try {
          return { ok: true, output: readSkillResource(skill, raw.path), truncated: false };
        } catch (err) {
          return { ok: false, output: "", truncated: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      return { ok: true, output: skill.body, truncated: false };
    },
  };
}
