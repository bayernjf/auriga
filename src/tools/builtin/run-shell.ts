import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { BoundedTextBuffer, terminateProcessTree } from "../process.js";
import { sandboxUnavailableError, wrapShellCommand } from "../sandbox.js";

export const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
export const MAX_SHELL_TIMEOUT_MS = 600_000;

export const runShellTool: Tool = {
  name: "run_shell",
  description: "Run a shell command in the working directory.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to execute." },
      timeoutMs: {
        type: "integer",
        description: `Optional timeout in milliseconds (default ${DEFAULT_SHELL_TIMEOUT_MS}, max ${MAX_SHELL_TIMEOUT_MS}).`,
        minimum: 1,
        maximum: MAX_SHELL_TIMEOUT_MS,
      },
    },
    required: ["command"],
  },
  dangerLevel: 3,
  execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { command, timeoutMs: requestedTimeout } = input as { command?: unknown; timeoutMs?: unknown };
    if (typeof command !== "string") {
      return Promise.resolve({ ok: false, output: "", truncated: false, error: "command must be a string" });
    }
    const timeoutMs = requestedTimeout ?? DEFAULT_SHELL_TIMEOUT_MS;
    if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_SHELL_TIMEOUT_MS) {
      return Promise.resolve({
        ok: false,
        output: "",
        truncated: false,
        error: `timeoutMs must be an integer between 1 and ${MAX_SHELL_TIMEOUT_MS}`,
      });
    }
    if (ctx.signal?.aborted) {
      return Promise.resolve({ ok: false, output: "", truncated: false, error: "aborted by user" });
    }
    if (ctx.sandbox?.mode === "workspace") {
      const unavailable = sandboxUnavailableError();
      if (unavailable) return Promise.resolve({ ok: false, output: "", truncated: false, error: unavailable });
    }

    return new Promise<ToolResult>((resolve) => {
      const sandbox = ctx.sandbox;
      const wrapped = sandbox?.mode === "workspace"
        ? wrapShellCommand(command, { cwd: ctx.cwd, allowNetwork: sandbox.allowNetwork })
        : undefined;
      const child: ChildProcessWithoutNullStreams = wrapped
        ? spawn(wrapped.file, wrapped.args, { cwd: ctx.cwd, detached: process.platform !== "win32" })
        : spawn(command, { shell: true, cwd: ctx.cwd, detached: process.platform !== "win32" });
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
        finish({ ok: false, output: output(), truncated: truncated(), error: `command timed out after ${timeoutMs}ms` });
      }, timeoutMs);
      if (ctx.signal?.aborted) abort();

      child.stdout.on("data", (d: Buffer) => stdout.append(d.toString()));
      child.stderr.on("data", (d: Buffer) => stderr.append(d.toString()));
      child.on("error", (e) => {
        stopTree();
        finish({ ok: false, output: output(), truncated: truncated(), error: e.message });
      });
      child.on("close", (code) => {
        if (code === 0) {
          finish({ ok: true, output: output(), truncated: truncated() });
        } else {
          finish({ ok: false, output: output(), truncated: truncated(), error: `exit code ${code ?? "unknown"}` });
        }
      });
    });
  },
};
