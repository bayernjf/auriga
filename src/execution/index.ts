import type { SandboxOptions } from "../tools/sandbox.js";
import { LocalBackend } from "./local.js";
import { SandboxBackend } from "./sandbox.js";
import type { ConfiguredBackendKind, ExecutionBackend } from "./types.js";

export * from "./types.js";
export { LocalBackend, type LocalBackendOptions } from "./local.js";
export { SandboxBackend, type SandboxBackendOptions } from "./sandbox.js";

export interface CreateExecutionBackendOptions {
  workspaceRoot: string;
  /** Explicit backend; omitted falls back to `sandbox` when workspace sandbox is requested. */
  backend?: ConfiguredBackendKind;
  sandbox?: SandboxOptions;
}

/** Create the execution backend for one session. Local is the default; sandbox is opt-in. */
export function createExecutionBackend(options: CreateExecutionBackendOptions): ExecutionBackend {
  const requested = options.backend ?? (options.sandbox?.mode === "workspace" ? "sandbox" : "local");
  if (requested === "sandbox") {
    if (options.sandbox !== undefined && options.sandbox.mode !== "workspace") {
      throw new Error('execution backend "sandbox" conflicts with --sandbox off');
    }
    return new SandboxBackend({
      workspaceRoot: options.workspaceRoot,
      allowNetwork: options.sandbox?.allowNetwork ?? false,
      ...(options.sandbox?.allowLoopbackNetwork === true ? { allowLoopbackNetwork: true } : {}),
      ...(options.sandbox?.isolateReads === true ? { isolateReads: true } : {}),
    });
  }
  if (options.sandbox?.mode === "workspace") {
    throw new Error('execution backend "local" conflicts with --sandbox workspace');
  }
  return new LocalBackend({ workspaceRoot: options.workspaceRoot });
}

/** Backend for a tool context: explicit backend wins, then legacy ctx.sandbox, then local. */
export function backendForContext(ctx: {
  cwd: string;
  backend?: ExecutionBackend;
  sandbox?: SandboxOptions;
}): ExecutionBackend {
  if (ctx.backend !== undefined) return ctx.backend;
  if (ctx.sandbox?.mode === "workspace") {
    return new SandboxBackend({
      workspaceRoot: ctx.cwd,
      allowNetwork: ctx.sandbox.allowNetwork,
      ...(ctx.sandbox.allowLoopbackNetwork === true ? { allowLoopbackNetwork: true } : {}),
      ...(ctx.sandbox.isolateReads === true ? { isolateReads: true } : {}),
    });
  }
  return new LocalBackend({ workspaceRoot: ctx.cwd });
}

/** Resolve the CLI/runtime backend choice from `--backend` and legacy `--sandbox`. */
export function resolveBackendKind(choice: {
  backend?: ConfiguredBackendKind;
  sandbox?: "off" | "workspace" | "strict";
}): ConfiguredBackendKind {
  if (choice.backend === "sandbox" || choice.sandbox === "workspace" || choice.sandbox === "strict") return "sandbox";
  return "local";
}

export { buildBackendEnvironment, isSensitiveEnvKey } from "./types.js";
