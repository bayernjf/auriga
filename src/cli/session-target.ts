import { existsSync, statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { SessionStore, isSessionId } from "../host/session/store.js";

/** Raised when a `<session>` argument names nothing that can be read. */
export class SessionTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionTargetError";
  }
}

export interface ResolvedSessionTarget {
  path: string;
  /** Set when the target named a stored session (by id or `last`). */
  sessionId?: string;
}

/**
 * Resolve the `<session>` argument shared by `auriga trace` and
 * `auriga sessions verify`: `last` (newest session of this workspace), a
 * session UUID (anywhere in the store), or an existing log file path.
 */
export function resolveSessionTarget(target: string, options: { cwd: string; root?: string }): ResolvedSessionTarget {
  const store = new SessionStore({ cwd: options.cwd, ...(options.root !== undefined ? { root: options.root } : {}) });
  const name = target.trim();
  if (name === "last" || name === "latest") {
    const latest = store.latest();
    if (!latest) throw new SessionTargetError(`no sessions stored for ${store.cwd}`);
    return { path: store.pathFor(latest.sessionId), sessionId: latest.sessionId };
  }
  if (isSessionId(name)) {
    const path = store.pathAnywhere(name);
    if (path === undefined) throw new SessionTargetError(`session not found: ${name}`);
    return { path, sessionId: name };
  }
  if (existsSync(name)) {
    const abs = resolvePath(name);
    if (!statSync(abs).isFile()) throw new SessionTargetError(`not a file: ${name}`);
    return { path: abs };
  }
  throw new SessionTargetError(`not a session id, "last", or an existing log file: ${name}`);
}