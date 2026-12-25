import type { Plugin } from "../plugin/types.js";
import type { Skill } from "./types.js";
import { makeReadSkillTool } from "./read-skill.js";
import { makeRunSkillScriptTool } from "./run-script.js";

/**
 * Skill plugin: registers read_skill (progressive-disclosure layer 2) and
 * run_skill_script (AU-88; D3, permission-gated and sandbox-aware) through the
 * same registerTool path as built-ins and MCP tools.
 */
export function makeSkillPlugin(skills: Skill[]): Plugin {
  return {
    name: "skills",
    version: "0.2.0",
    register(host) {
      if (skills.length > 0) {
        host.registerTool(makeReadSkillTool(skills));
        host.registerTool(makeRunSkillScriptTool(skills));
      }
    },
  };
}
