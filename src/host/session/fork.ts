import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { chainEvents, verifyLogChain } from "../../log/hash-chain.js";
import type { LogEvent } from "../../log/events.js";
import {
  InvalidSessionIdError,
  SessionExistsError,
  SessionStore,
  isSessionId,
  sessionRoot,
} from "./store.js";

/** The fork failed because the source log did not pass integrity verification. */
export class ForkIntegrityError extends Error {
  readonly exitCode = 1;
  constructor(message: string) {
    super(message);
    this.name = "ForkIntegrityError";
  }
}

/** The fork request itself was invalid (not a session, bad line, existing id...). */
export class ForkRequestError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = "ForkRequestError";
  }
}

export interface SessionForkMeta {
  version: 1;
  parentSessionId?: string;
  /** Physical 1-based line in the source session where the fork was cut. */
  forkEventLine: number;
  /** 0-based event index (corrupt/blank lines excluded) of the fork point. */
  forkEventIndex: number;
  forkedAt: number;
  /** Hash of the last event copied into the fork, when the source was chained. */
  sourceHeadHash?: string;
}

export interface ForkSessionOptions {
  sourcePath: string;
  /** Working directory used when the source is not a stored session file. */
  cwd: string;
  root?: string;
  parentSessionId?: string;
  /** Keep events through this source line (1-based); omitted copies all events. */
  atLine?: number;
  /** Explicit new session id; omitted generates a UUID. */
  newId?: string;
}

export interface ForkedSession {
  id: string;
  path: string;
  metaPath: string;
  parentSessionId?: string;
  forkEventLine: number;
  forkEventIndex: number;
  events: number;
  sourceHeadHash?: string;
}

export function forkMetaPath(sessionPath: string): string {
  return sessionPath.replace(/\.jsonl$/, ".fork.json");
}

/** Read fork metadata next to a session file; malformed metadata is ignored. */
export function readForkMeta(sessionPath: string): SessionForkMeta | undefined {
  const path = forkMetaPath(sessionPath);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SessionForkMeta>;
    if (parsed.version !== 1 || typeof parsed.forkEventLine !== "number") return undefined;
    return parsed as SessionForkMeta;
  } catch {
    return undefined;
  }
}

function sourceCwdInRoot(sourcePath: string, root: string, fallback: string): { cwd: string; stored: boolean } {
  const rel = relative(resolve(root), resolve(sourcePath));
  const stored = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  if (!stored) return { cwd: fallback, stored: false };
  const dir = dirname(resolve(sourcePath));
  try {
    const cwd = readFileSync(join(dir, "cwd.txt"), "utf8").trim();
    if (cwd) return { cwd, stored: true };
  } catch {
    // Fall through to the caller's cwd.
  }
  return { cwd: fallback, stored: true };
}

/**
 * Create a new session from a prefix of an existing log (AU-89). The source
 * file is only read: it is never modified. The copied prefix is re-chained from
 * genesis so the new session verifies on its own, and a `<id>.fork.json`
 * sidecar records the parent and the source fork line for the session tree.
 */
export function forkSession(options: ForkSessionOptions): ForkedSession {
  const sourcePath = resolve(options.sourcePath);
  if (!existsSync(sourcePath)) throw new ForkRequestError(`source session not found: ${options.sourcePath}`);

  const content = readFileSync(sourcePath, "utf8");
  const verification = verifyLogChain(content);
  if (!verification.ok) {
    const detail = verification.issues
      .slice(0, 3)
      .map((issue) => `line ${issue.line}: ${issue.kind}: ${issue.detail}`)
      .join("; ");
    throw new ForkIntegrityError(
      `source session failed integrity verification (${verification.issues.length} issue(s)): ${detail}`,
    );
  }

  const parsed: { line: number; event: LogEvent }[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw) continue;
    try {
      parsed.push({ line: i + 1, event: JSON.parse(raw) as LogEvent });
    } catch (err) {
      throw new ForkIntegrityError(`source session line ${i + 1} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (parsed.length === 0) throw new ForkRequestError("source session has no events to fork");

  let cutIndex = parsed.length - 1;
  if (options.atLine !== undefined) {
    if (!Number.isInteger(options.atLine) || options.atLine < 1) {
      throw new ForkRequestError("--at must be a positive integer line number");
    }
    cutIndex = parsed.findIndex((entry) => entry.line === options.atLine);
    if (cutIndex < 0) {
      const first = parsed[0]!.line;
      const last = parsed[parsed.length - 1]!.line;
      throw new ForkRequestError(
        `fork point line ${options.atLine} is not a session event (valid event lines: ${first}..${last})`,
      );
    }
  }
  const forkPoint = parsed[cutIndex]!;
  const selected = parsed.slice(0, cutIndex + 1).map((entry) => entry.event);
  const sealed = chainEvents(selected);
  const forkContent = `${sealed.map((event) => JSON.stringify(event)).join("\n")}\n`;

  const root = options.root ?? sessionRoot();
  const sourceInfo = sourceCwdInRoot(sourcePath, root, options.cwd);
  const targetCwd = sourceInfo.cwd;
  const store = new SessionStore({ cwd: targetCwd, root });
  const id = options.newId ?? randomUUID();
  let path: string;
  try {
    path = store.pathFor(id);
  } catch (err) {
    if (err instanceof InvalidSessionIdError) throw new ForkRequestError(err.message);
    throw err;
  }
  if (existsSync(path)) throw new ForkRequestError(new SessionExistsError(id).message);

  const parentSessionId =
    options.parentSessionId ??
    (sourceInfo.stored && isSessionId(basename(sourcePath, ".jsonl"))
      ? basename(sourcePath, ".jsonl")
      : undefined);

  mkdirSync(store.dir, { recursive: true });
  if (!existsSync(join(store.dir, "cwd.txt"))) writeFileSync(join(store.dir, "cwd.txt"), `${store.cwd}\n`);
  const metaPath = forkMetaPath(path);
  if (existsSync(metaPath)) throw new ForkRequestError(`fork metadata already exists for ${id}`);
  try {
    writeFileSync(path, forkContent, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ForkRequestError(new SessionExistsError(id).message);
    throw err;
  }
  const sourceHeadHash = sealed[sealed.length - 1]?.hash;
  const meta: SessionForkMeta = {
    version: 1,
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    forkEventLine: forkPoint.line,
    forkEventIndex: cutIndex,
    forkedAt: Date.now(),
    ...(sourceHeadHash !== undefined ? { sourceHeadHash } : {}),
  };
  try {
    writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ForkRequestError(`fork metadata already exists for ${id}`);
    rmSync(path, { force: true });
    throw err;
  }

  return {
    id,
    path,
    metaPath,
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
    forkEventLine: forkPoint.line,
    forkEventIndex: cutIndex,
    events: sealed.length,
    ...(sourceHeadHash !== undefined ? { sourceHeadHash } : {}),
  };
}
