import type { Plugin } from "../plugin/types.js";
import type { Skill } from "./types.js";
import { makeReadSkillTool } from "./read-skill.js";

/**
 * Skill plugin: registers the read_skill tool (progressive-disclosure layer 2)
 * through the same registerTool path as built-ins and MCP tools. Scripts inside
 * a Skill are not executed in M1 (sandbox is the next work unit).
 */
export function makeSkillPlugin(skills: Skill[]): Plugin {
  return {
    name: "skills",
    version: "0.1.0",
    register(host) {
      if (skills.length > 0) host.registerTool(makeReadSkillTool(skills));
    },
  };
}
