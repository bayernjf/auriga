import { resolve } from "node:path";
import type { CliArgs } from "./args.js";
import { SessionStore } from "../host/session/store.js";
import { verifySessionFile, type SessionIntegrityResult } from "../host/session/integrity.js";
import { ForkIntegrityError, ForkRequestError, forkSession } from "../host/session/fork.js";
import { buildSessionTree, formatSessionTree } from "../host/session/tree.js";
import { parseFailureFilter, searchSessions } from "../host/session/search.js";
import { resolveSessionTarget } from "./session-target.js";
import { parseSince } from "./stats.js";

const USAGE = [
  'Usage: auriga sessions verify [<session-id | "last" | path>] [--json]',
  "       auriga sessions search <query...> [--project <dir>] [--since <window>] [--failure <type>] [--json]",
  '       auriga sessions tree [<session-id | "last" | path>] [--project <dir>] [--json]',
  '       auriga sessions fork <session-id | "last" | path> [--at <line>] [--session-id <uuid>] [--json]',
].join("\n") + "\n";

export type VerifiedSessionFile = SessionIntegrityResult;

function usageError(message?: string): void {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write(USAGE);
  process.exitCode = 2;
}

function projectFrom(args: CliArgs): string | undefined {
  const value = args.project ?? args.cwd;
  return value === undefined ? undefined : resolve(value);
}

async function runVerify(words: string[], args: CliArgs): Promise<void> {
  if (words.length > 2) {
    usageError();
    return;
  }
  const cwd = args.cwd ?? process.cwd();
  let targets: string[];
  try {
    if (words[1] !== undefined) {
      targets = [resolveSessionTarget(words[1], { cwd }).path];
    } else {
      targets = new SessionStore({ cwd }).files().map((f) => f.path);
    }
  } catch (err) {
    process.stderr.write(`sessions: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }

  const results: VerifiedSessionFile[] = targets.map((path) => verifySessionFile(path));
  const failed = results.filter((r) => r.error !== undefined || !r.verification?.ok).length;
  const ok = results.length - failed;

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: failed === 0,
          files: results.map((r) =>
            r.verification ? { path: r.path, ...r.verification } : { path: r.path, ok: false, error: r.error },
          ),
        },
        null,
        2,
      )}\n`,
    );
  } else if (results.length === 0) {
    process.stdout.write("no sessions to verify\n");
  } else {
    const out: string[] = [];
    for (const r of results) {
      if (r.error !== undefined) {
        out.push(`✗ ${r.path}: cannot read: ${r.error}`);
        continue;
      }
      const v = r.verification!;
      if (!v.ok) {
        out.push(`✗ ${r.path}: ${v.issues.length} issue(s) in ${v.lines} line(s)`);
        for (const issue of v.issues) out.push(`    line ${issue.line}: ${issue.kind}: ${issue.detail}`);
      } else if (v.chained === 0) {
        out.push(`- ${r.path}: ${v.lines} line(s), no hash chain (written before hash chains existed)`);
      } else {
        out.push(
          `✓ ${r.path}: ${v.chained} line(s) chained${v.unchained ? `, ${v.unchained} legacy prefix line(s)` : ""}, head ${v.headHash!.slice(0, 16)}`,
        );
      }
    }
    out.push(`verified ${results.length} file(s): ${ok} ok, ${failed} failed`);
    process.stdout.write(`${out.join("\n")}\n`);
  }
  if (failed > 0) process.exitCode = 1;
}

async function runSearch(words: string[], args: CliArgs): Promise<void> {
  const query = words.slice(1).join(" ").trim();
  let failures: string[];
  try {
    failures = parseFailureFilter(args.failure);
  } catch (err) {
    usageError(err instanceof Error ? err.message : String(err));
    return;
  }
  if (query === "" && failures.length === 0) {
    usageError("sessions search needs a query or --failure");
    return;
  }
  let sinceCutoff: number | undefined;
  try {
    sinceCutoff = args.since !== undefined ? parseSince(args.since) : undefined;
  } catch (err) {
    usageError(err instanceof Error ? err.message : String(err));
    return;
  }
  const project = projectFrom(args);
  try {
    const report = searchSessions({
      cwd: args.cwd ?? process.cwd(),
      ...(project !== undefined ? { project } : {}),
      ...(sinceCutoff !== undefined ? { sinceCutoff } : {}),
      ...(failures.length > 0 ? { failures } : {}),
      ...(query !== "" ? { query } : {}),
    });
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ...report,
            filters: {
              ...(project !== undefined ? { project } : {}),
              ...(args.since !== undefined ? { since: args.since } : {}),
              ...(args.failure !== undefined ? { failure: args.failure } : {}),
            },
          },
          null,
          2,
        )}\n`,
      );
      return;
    }
    if (report.matches.length === 0) {
      process.stdout.write(`no matches (${report.scanned} session(s) scanned)\n`);
      return;
    }
    const out = report.matches.map((match) => {
      const tags = match.failureTypes.length > 0 ? ` {${match.failureTypes.join(",")}}` : "";
      const cwd = match.cwd !== "" ? ` — ${match.cwd}` : "";
      return `${match.sessionId}:${match.line} [${match.eventType}${tags}] ${match.snippet}${cwd}`;
    });
    const sessionCount = new Set(report.matches.map((match) => match.sessionId)).size;
    out.push(`found ${report.matches.length} match(es) in ${sessionCount} session(s) (${report.scanned} scanned)`);
    process.stdout.write(`${out.join("\n")}\n`);
  } catch (err) {
    process.stderr.write(`sessions search: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}

async function runTree(words: string[], args: CliArgs): Promise<void> {
  if (words.length > 2) {
    usageError();
    return;
  }
  const cwd = args.cwd ?? process.cwd();
  let currentSessionId: string | undefined;
  if (words[1] !== undefined) {
    try {
      currentSessionId = resolveSessionTarget(words[1], { cwd }).sessionId;
    } catch (err) {
      process.stderr.write(`sessions tree: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 2;
      return;
    }
  }
  const project = projectFrom(args);
  const report = buildSessionTree({
    cwd,
    ...(project !== undefined ? { project } : {}),
    ...(currentSessionId !== undefined ? { currentSessionId } : {}),
  });
  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatSessionTree(report));
  }
}

async function runFork(words: string[], args: CliArgs): Promise<void> {
  const target = words[1];
  if (words.length !== 2 || target === undefined) {
    usageError();
    return;
  }
  const cwd = args.cwd ?? process.cwd();
  let sourcePath: string;
  let parentSessionId: string | undefined;
  try {
    const resolved = resolveSessionTarget(target, { cwd });
    sourcePath = resolved.path;
    parentSessionId = resolved.sessionId;
  } catch (err) {
    process.stderr.write(`sessions fork: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  try {
    const fork = forkSession({
      sourcePath,
      cwd,
      ...(parentSessionId !== undefined ? { parentSessionId } : {}),
      ...(args.at !== undefined ? { atLine: args.at } : {}),
      ...(args.sessionId !== undefined ? { newId: args.sessionId } : {}),
    });
    const verified = verifySessionFile(fork.path);
    const verifiedOk = verified.error === undefined && verified.verification?.ok === true;
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            version: 1,
            sessionId: fork.id,
            parentSessionId: fork.parentSessionId ?? null,
            forkEventLine: fork.forkEventLine,
            forkEventIndex: fork.forkEventIndex,
            events: fork.events,
            path: fork.path,
            verified: verifiedOk,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      const parent = fork.parentSessionId ?? "session";
      process.stdout.write(
        `forked ${parent}@line ${fork.forkEventLine} -> ${fork.id}\n` +
          `  path: ${fork.path}\n` +
          `  events: ${fork.events}\n` +
          `  verified: ${verifiedOk ? "ok" : "FAILED"}\n`,
      );
    }
    if (!verifiedOk) process.exitCode = 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`sessions fork: ${message}\n`);
    process.exitCode =
      err instanceof ForkIntegrityError || err instanceof ForkRequestError ? err.exitCode : 1;
  }
}

/**
 * `auriga sessions` (AU-87 verify + AU-89 fork/search/tree): log integrity,
 * keyword/failure search across stored sessions, the fork tree, and creating a
 * new branch from any historical source line without touching the original.
 */
export async function runSessionsCommand(args: CliArgs): Promise<void> {
  const words = args.goal.trim().split(/\s+/).filter(Boolean);
  const action = words[0];
  if (action === "verify") {
    await runVerify(words, args);
    return;
  }
  if (action === "search") {
    await runSearch(words, args);
    return;
  }
  if (action === "tree") {
    await runTree(words, args);
    return;
  }
  if (action === "fork") {
    await runFork(words, args);
    return;
  }
  usageError();
}
