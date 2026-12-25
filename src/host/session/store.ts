import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { FileEventLog } from "../../log/file-event-log.js";

/**
 * Session storage (H3-1, design §9.1). A session is one JSONL event log under
 * `~/.auriga/sessions/<cwdKey>/<sessionId>.jsonl`, where `cwdKey` is the first
 * 16 hex digits of the SHA-256 of the session's absolute working directory.
 *
 * The file is exactly what `FileEventLog` writes, so `--dream --log-dir` and
 * `--improve --log-file` can read a session file without any conversion.
 */

/** Session ids are UUIDs. Anything else could escape the session directory. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

export class InvalidSessionIdError extends Error {
  constructor(readonly sessionId: string) {
    super(`invalid session id (expected a UUID): ${sessionId}`);
    this.name = "InvalidSessionIdError";
  }
}

export class SessionExistsError extends Error {
  constructor(readonly sessionId: string) {
    super(`session already exists: ${sessionId}`);
    this.name = "SessionExistsError";
  }
}

export class SessionNotFoundError extends Error {
  constructor(readonly sessionId: string) {
    super(`session not found: ${sessionId}`);
    this.name = "SessionNotFoundError";
  }
}

/** Root of the session tree; injected in tests so they never touch a real home. */
export function sessionRoot(home: string = homedir()): string {
  return join(home, ".auriga", "sessions");
}

/** One directory per workspace: SHA-256 of the absolute cwd, first 16 hex digits. */
export function cwdKey(cwd: string): string {
  return createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 16);
}

export interface SessionSummary {
  sessionId: string;
  /** Working directory the session ran in; empty when the marker is missing. */
  cwd: string;
  /** First goal of the session, truncated to 80 characters. */
  title: string;
  /** Last write to the session file, in ms since the epoch. */
  updatedAt: number;
}

export interface CreatedSession {
  id: string;
  path: string;
  log: FileEventLog;
}

export interface SessionStoreOptions {
  /** Working directory of the session; the directory key is derived from it. */
  cwd: string;
  /** Root of the session tree; defaults to `~/.auriga/sessions`. */
  root?: string;
}

/** Marker that lets a listing recover the cwd behind a hashed directory name. */
const CWD_MARKER = "cwd.txt";

/** Title of a session: the first goal, read from the head of the file only. */
function readTitle(path: string): string {
  let handle: number | undefined;
  try {
    handle = openSync(path, "r");
    const buffer = Buffer.alloc(64 * 1024);
    const read = readSync(handle, buffer, 0, buffer.length, 0);
    for (const line of buffer.subarray(0, read).toString("utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let event: { type?: string; message?: { content?: unknown } };
      try {
        event = JSON.parse(trimmed) as typeof event;
      } catch {
        // A head read can end mid-line; that partial line carries no title.
        continue;
      }
      if (event.type === "goal" && typeof event.message?.content === "string") {
        return event.message.content.slice(0, 80);
      }
    }
    return "";
  } catch {
    return "";
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

function summariesIn(dir: string, cwd: string): SessionSummary[] {
  if (!existsSync(dir)) return [];
  const out: SessionSummary[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const sessionId = entry.name.slice(0, -".jsonl".length);
    if (!isSessionId(sessionId)) continue;
    const path = join(dir, entry.name);
    let updatedAt = 0;
    try {
      updatedAt = statSync(path).mtimeMs;
    } catch {
      continue;
    }
    out.push({ sessionId, cwd, title: readTitle(path), updatedAt });
  }
  return out;
}

function byNewestFirst(a: SessionSummary, b: SessionSummary): number {
  return b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId);
}

export class SessionStore {
  /** Absolute working directory of the sessions this store addresses. */
  readonly cwd: string;
  readonly root: string;
  readonly key: string;

  constructor(options: SessionStoreOptions) {
    this.cwd = resolve(options.cwd);
    this.root = options.root ?? sessionRoot();
    this.key = cwdKey(this.cwd);
  }

  /** Directory holding the sessions of this workspace. */
  get dir(): string {
    return join(this.root, this.key);
  }

  pathFor(sessionId: string): string {
    if (!isSessionId(sessionId)) throw new InvalidSessionIdError(sessionId);
    return join(this.dir, `${sessionId}.jsonl`);
  }

  exists(sessionId: string): boolean {
    return existsSync(this.pathFor(sessionId));
  }

  /**
   * Start a new session. An id that is already taken is an error: a session is
   * never overwritten, because its log is the record of what already ran.
   */
  create(sessionId: string = randomUUID()): CreatedSession {
    const path = this.pathFor(sessionId);
    if (existsSync(path)) throw new SessionExistsError(sessionId);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, CWD_MARKER), `${this.cwd}\n`);
    return { id: sessionId, path, log: FileEventLog.create(path) };
  }

  /** Open an existing session file; a missing session is an error. */
  load(sessionId: string): FileEventLog {
    const path = this.pathFor(sessionId);
    if (!existsSync(path)) throw new SessionNotFoundError(sessionId);
    return FileEventLog.load(path);
  }

  /** Sessions of this workspace, newest first. */
  list(): SessionSummary[] {
    return summariesIn(this.dir, this.cwd).sort(byNewestFirst);
  }

  /** Sessions of every workspace, newest first; `cwd` comes from the marker. */
  listAll(): SessionSummary[] {
    if (!existsSync(this.root)) return [];
    const out: SessionSummary[] = [];
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(this.root, entry.name);
      let cwd = "";
      try {
        cwd = readFileSync(join(dir, CWD_MARKER), "utf8").trim();
      } catch {
        // A directory written before the marker existed still lists; its cwd
        // is simply unknown.
      }
      out.push(...summariesIn(dir, cwd));
    }
    return out.sort(byNewestFirst);
  }

  /** The session `--continue` picks: the most recently written one here. */
  latest(): SessionSummary | undefined {
    return this.list()[0];
  }

  /** Resolve a session id anywhere in the tree, for `trace` / `sessions verify`. */
  pathAnywhere(sessionId: string): string | undefined {
    if (!isSessionId(sessionId)) throw new InvalidSessionIdError(sessionId);
    if (!existsSync(this.root)) return undefined;
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(this.root, entry.name, `${sessionId}.jsonl`);
      if (existsSync(path)) return path;
    }
    return undefined;
  }

  /** Every session file under the root, newest first. */
  files(): { sessionId: string; path: string }[] {
    if (!existsSync(this.root)) return [];
    const out: { sessionId: string; path: string; mtime: number }[] = [];
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(this.root, entry.name);
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const sessionId = file.name.slice(0, -".jsonl".length);
        if (!isSessionId(sessionId)) continue;
        const path = join(dir, file.name);
        try {
          out.push({ sessionId, path, mtime: statSync(path).mtimeMs });
        } catch {
          // Vanished between readdir and stat.
        }
      }
    }
    return out.sort((a, b) => b.mtime - a.mtime).map(({ sessionId, path }) => ({ sessionId, path }));
  }

  /** Delete the session file and its fork metadata sidecar, if any. */
  delete(sessionId: string): boolean {
    const path = this.pathFor(sessionId);
    const meta = path.replace(/\.jsonl$/, ".fork.json");
    rmSync(meta, { force: true });
    if (!existsSync(path)) return false;
    rmSync(path, { force: true });
    return true;
  }

  /**
   * Delete a session wherever it lives in the tree. A session id names a file
   * in exactly one workspace directory, so the caller does not have to know
   * which; returns whether there was one.
   */
  deleteAnywhere(sessionId: string): boolean {
    if (!isSessionId(sessionId)) throw new InvalidSessionIdError(sessionId);
    if (!existsSync(this.root)) return false;
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(this.root, entry.name, `${sessionId}.jsonl`);
      const meta = join(this.root, entry.name, `${sessionId}.fork.json`);
      if (!existsSync(path)) {
        rmSync(meta, { force: true });
        continue;
      }
      rmSync(path, { force: true });
      rmSync(meta, { force: true });
      return true;
    }
    return false;
  }
}
