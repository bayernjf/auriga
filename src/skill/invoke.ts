import type { Skill } from "./types.js";

/** Prompt for an explicit `/skill:name` invocation (AU-88). */
export function renderSkillInvocation(skill: Skill, input?: string): string {
  const meta = [
    skill.version !== undefined ? `version ${skill.version}` : "",
    skill.source !== undefined ? `source ${skill.source}` : "",
  ].filter(Boolean);
  const header = `[skill:${skill.name}]${meta.length > 0 ? ` (${meta.join(", ")})` : ""}`;
  const body = skill.body.trim();
  const request = input?.trim() ?? "";
  return [header, body, request ? `User request: ${request}` : ""].filter(Boolean).join("\n\n");
}