import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import type { Tool, ToolContext, ToolResult } from "../types.js";
import { BoundedTextBuffer, terminateProcessTree } from "../tools/process.js";
import { sandboxUnavailableError, wrapShellCommand } from "../tools/sandbox.js";
import { resolveSkillResource } from "./resources.js";
import type { Skill } from "./types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 600_000;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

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
    execute(input, ctx: ToolContext): Promise<ToolResult> {
      const raw = input as { skill?: unknown; script?: unknown; args?: unknown; timeoutMs?: unknown };
      if (typeof raw.skill !== "string") return Promise.resolve(fail("skill must be a string"));
      if (typeof raw.script !== "string") return Promise.resolve(fail("script must be a string"));
      const timeoutMs = raw.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
        return Promise.resolve(fail(`timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}`));
      }
      let args: string[] = [];
      if (raw.args !== undefined) {
        if (!Array.isArray(raw.args) || raw.args.some((value) => typeof value !== "string")) {
          return Promise.resolve(fail("args must be an array of strings"));
        }
        args = raw.args as string[];
      }
      const skill = skills.find((candidate) => candidate.name === raw.skill);
      if (!skill) return Promise.resolve(fail(`unknown skill: ${raw.skill}`));
      if (!(skill.permissions ?? []).includes("shell")) {
        return Promise.resolve(fail(`skill "${skill.name}" does not declare the "shell" permission in SKILL.md`));
      }
      if (ctx.signal?.aborted) return Promise.resolve(fail("aborted by user"));

      const scriptPath = raw.script.startsWith("scripts/") ? raw.script : `scripts/${raw.script}`;
      let absolute: string;
      try {
        absolute = resolveSkillResource(skill, scriptPath, { subdir: "scripts" });
      } catch (err) {
        return Promise.resolve(fail(err instanceof Error ? err.message : String(err)));
      }

      let argv: string[];
      try {
        const stat = statSync(absolute);
        if ((stat.mode & 0o111) !== 0) {
          argv = [absolute, ...args];
        } else {
          const interpreter = shebangArgv(absolute);
          if (!interpreter) return Promise.resolve(fail(`skill script is not executable and has no shebang: ${raw.script}`));
          argv = [...interpreter, absolute, ...args];
        }
      } catch (err) {
        return Promise.resolve(fail(err instanceof Error ? err.message : String(err)));
      }

      if (ctx.sandbox?.mode === "workspace") {
        const unavailable = sandboxUnavailableError();
        if (unavailable) return Promise.resolve(fail(unavailable));
      }

      return new Promise<ToolResult>((resolve) => {
        const wrapped = ctx.sandbox?.mode === "workspace" ? wrapForSandbox(argv, ctx) : undefined;
        const child: ChildProcess = wrapped
          ? spawn(wrapped.file, wrapped.args, { cwd: ctx.cwd, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] })
          : spawn(argv[0]!, argv.slice(1), {
              cwd: ctx.cwd,
              detached: process.platform !== "win32",
              stdio: ["ignore", "pipe", "pipe"],
            });
        const stdout = new BoundedTextBuffer();
        const stderr = new BoundedTextBuffer();
        let settled = false;

        const output = (): string =>
          (stdout.toString() + (stderr.toString() ? `\n[stderr]\n${stderr.toString()}` : "")).trim();
        const truncated = (): boolean => stdout.truncated || stderr.truncated;
        const stopTree = (): void => {
          terminateProcessTree(child, "SIGTERM");
          setTimeout(() => terminateProcessTree(child, "SIGKILL"), 250);
        };
        const finish = (result: ToolResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          ctx.signal?.removeEventListener("abort", abort);
          resolve(result);
        };
        const abort = () => {
          stopTree();
          finish({ ok: false, output: output(), truncated: truncated(), error: "aborted by user" });
        };
        ctx.signal?.addEventListener("abort", abort, { once: true });

        const timer = setTimeout(() => {
          stopTree();
          finish({ ok: false, output: output(), truncated: truncated(), error: `script timed out after ${timeoutMs}ms` });
        }, timeoutMs);
        if (ctx.signal?.aborted) abort();

        child.stdout?.on("data", (data: Buffer) => stdout.append(data.toString()));
        child.stderr?.on("data", (data: Buffer) => stderr.append(data.toString()));
        child.on("error", (err) => {
          stopTree();
          finish({ ok: false, output: output(), truncated: truncated(), error: err.message });
        });
        child.on("close", (code) => {
          if (code === 0) finish({ ok: true, output: output(), truncated: truncated() });
          else finish({ ok: false, output: output(), truncated: truncated(), error: `exit code ${code ?? "unknown"}` });
        });
      });
    },
  };
}

function wrapForSandbox(argv: string[], ctx: ToolContext): { file: string; args: string[] } {
  const command = argv.map(shellQuote).join(" ");
  return wrapShellCommand(command, {
    cwd: ctx.cwd,
    allowNetwork: ctx.sandbox?.allowNetwork ?? false,
  });
}