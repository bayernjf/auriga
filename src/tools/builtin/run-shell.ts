import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { noteSandboxUnavailable, sandboxAvailable, wrapShellCommand } from "../sandbox.js";

const DEFAULT_TIMEOUT_MS = 30_000;

export const runShellTool: Tool = {
  name: "run_shell",
  description: "Run a shell command in the working directory.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute." },
    },
    required: ["command"],
  },
  dangerLevel: 3,
  execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { command } = input as { command?: unknown };
    if (typeof command !== "string") {
      return Promise.resolve({ ok: false, output: "", truncated: false, error: "command must be a string" });
    }
    if (ctx.signal?.aborted) {
      return Promise.resolve({ ok: false, output: "", truncated: false, error: "aborted by user" });
    }
    return new Promise<ToolResult>((resolve) => {
      const sandbox = ctx.sandbox;
      let child: ChildProcessWithoutNullStreams;
      if (sandbox && sandbox.mode === "workspace") {
        if (sandboxAvailable()) {
          const wrapped = wrapShellCommand(command, { cwd: ctx.cwd, allowNetwork: sandbox.allowNetwork });
          child = spawn(wrapped.file, wrapped.args, { cwd: ctx.cwd });
        } else {
          noteSandboxUnavailable();
          child = spawn(command, { shell: true, cwd: ctx.cwd });
        }
      } else {
        child = spawn(command, { shell: true, cwd: ctx.cwd });
      }
      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (result: ToolResult) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          ctx.signal?.removeEventListener("abort", abort);
          resolve(result);
        }
      };

      const abort = () => {
        child.kill("SIGTERM");
        finish({ ok: false, output: "", truncated: false, error: "aborted by user" });
      };
      ctx.signal?.addEventListener("abort", abort, { once: true });

      const timer = setTimeout(() => {
        child.kill();
        finish({ ok: false, output: "", truncated: false, error: `command timed out after ${DEFAULT_TIMEOUT_MS}ms` });
      }, DEFAULT_TIMEOUT_MS);

      child.stdout.on("data", (d: Buffer) => {
        stdout += d.toString();
      });
      child.stderr.on("data", (d: Buffer) => {
        stderr += d.toString();
      });
      child.on("error", (e) => {
        finish({ ok: false, output: "", truncated: false, error: e.message });
      });
      child.on("close", (code) => {
        const output = (stdout + (stderr ? `\n[stderr]\n${stderr}` : "")).trim();
        if (code === 0) {
          finish({ ok: true, output, truncated: false });
        } else {
          finish({ ok: false, output, truncated: false, error: `exit code ${code ?? "unknown"}` });
        }
      });
    });
  },
};
