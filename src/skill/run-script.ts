import { readFileSync, statSync } from "node:fs";
import type { Tool, ToolContext, ToolResult } from "../types.js";
import { backendForContext } from "../execution/index.js";
import { resolveSkillResource } from "./resources.js";
import type { Skill } from "./types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;

/** First line shebang for non-executable scripts; undefined when absent. */
function shebangArgv(path: string): string[] | undefined {
  let firstLine: string;
  try {
    firstLine = readFileSync(path, "utf8").split("\n")[0] ?? "";
  } catch {
    return undefined;
  }
  if (!firstLine.startsWith("#!")) return undefined;
  const parts = firstLine.slice(2).trim().split(/\s+/).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

/**
 * `run_skill_script` (AU-88) executes a skill's `scripts/` entry. It is a D3
 * tool, so the unified executor's permission gate, hooks, output contract and
 * sandbox apply exactly like `run_shell`; the skill must also declare the
 * `shell` permission in SKILL.md.
 */
export function makeRunSkillScriptTool(skills: Skill[]): Tool {
  return {
    name: "run_skill_script",
    description:
      "Run a script from a skill's scripts/ directory. The skill must declare permissions: shell; execution goes through the D3 permission gate and workspace sandbox when enabled.",
    inputSchema: {
      type: "object",
      properties: {
        skill: { type: "string", description: "Skill name." },
        script: { type: "string", description: "Script path inside the skill's scripts/ directory." },
        args: { type: "array", items: { type: "string" }, description: "Optional arguments passed to the script." },
        timeoutMs: {
          type: "integer",
          description: `Optional timeout in milliseconds (default ${DEFAULT_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS}).`,
          minimum: 1,
          maximum: MAX_TIMEOUT_MS,
        },
      },
      required: ["skill", "script"],
    },
    dangerLevel: 3,
    // Owns per-call timeoutMs (default 30s, max 600s); opt out of executor guard.
    timeoutMs: 0,
    async execute(input, ctx: ToolContext): Promise<ToolResult> {
      const raw = input as { skill?: unknown; script?: unknown; args?: unknown; timeoutMs?: unknown };
      if (typeof raw.skill !== "string") return fail("skill must be a string");
      if (typeof raw.script !== "string") return fail("script must be a string");
      const timeoutMs = raw.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
        return fail(`timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}`);
      }
      let args: string[] = [];
      if (raw.args !== undefined) {
        if (!Array.isArray(raw.args) || raw.args.some((value) => typeof value !== "string")) {
          return fail("args must be an array of strings");
        }
        args = raw.args as string[];
      }
      const skill = skills.find((candidate) => candidate.name === raw.skill);
      if (!skill) return fail(`unknown skill: ${raw.skill}`);
      if (!(skill.permissions ?? []).includes("shell")) {
        return fail(`skill "${skill.name}" does not declare the "shell" permission in SKILL.md`);
      }
      if (ctx.signal?.aborted) return fail("aborted by user");
      const backend = backendForContext(ctx);
      if (!backend.capabilities.exec) {
        return fail(backend.capabilities.unavailableReason ?? `execution backend "${backend.id}" does not support exec`);
      }
      if (!backend.capabilities.localFiles) {
        return fail(
          `run_skill_script currently requires a local-files backend; backend "${backend.id}" cannot access local skill scripts`,
        );
      }

      const scriptPath = raw.script.startsWith("scripts/") ? raw.script : `scripts/${raw.script}`;
      let absolute: string;
      try {
        absolute = resolveSkillResource(skill, scriptPath, { subdir: "scripts" });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }

      let argv: string[];
      try {
        const stat = statSync(absolute);
        if ((stat.mode & 0o111) !== 0) {
          argv = [absolute, ...args];
        } else {
          const interpreter = shebangArgv(absolute);
          if (!interpreter) return fail(`skill script is not executable and has no shebang: ${raw.script}`);
          argv = [...interpreter, absolute, ...args];
        }
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }

      const result = await backend.exec({
        command: argv[0]!,
        args: argv.slice(1),
        cwd: ctx.cwd,
        timeoutMs,
        label: "script",
        ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      });
      const toolResult: ToolResult = {
        ok: result.ok,
        output: result.output,
        truncated: result.truncated,
      };
      if (result.error !== undefined) toolResult.error = result.error;
      return toolResult;
    },
  };
}
