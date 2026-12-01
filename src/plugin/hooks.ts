import type { Termination } from "../types.js";
import type { Hook, RunContext, TurnContext } from "./types.js";

/**
 * Lifecycle hook runners. Hooks execute in registration order; a hook error
 * propagates to the caller (the kernel decides how to handle it). Register-time
 * isolation (fail-closed) is separate and lives in load.ts.
 */

export async function runBeforeRun(hooks: Hook[], ctx: RunContext): Promise<void> {
  for (const hook of hooks) {
    await hook.beforeRun?.(ctx);
  }
}

export async function runAfterRun(hooks: Hook[], ctx: RunContext, term: Termination): Promise<void> {
  for (const hook of hooks) {
    await hook.afterRun?.(ctx, term);
  }
}

export async function runBeforeTurn(hooks: Hook[], ctx: TurnContext): Promise<void> {
  for (const hook of hooks) {
    await hook.beforeTurn?.(ctx);
  }
}

export async function runAfterTurn(hooks: Hook[], ctx: TurnContext): Promise<void> {
  for (const hook of hooks) {
    await hook.afterTurn?.(ctx);
  }
}
