import { createHash } from "node:crypto";
import type { LogEvent } from "./events.js";

/**
 * Optional hash chain for session logs (AU-87).
 *
 * Every appended line carries `prevHash` (the previous line's `hash`, or the
 * genesis value for the first chained line) and `hash` (SHA-256 of the previous
 * hash and a canonical form of the event itself). Editing, removing or
 * reordering a chained line breaks the chain at a known line number.
 *
 * The chain lives inside the file: it catches edits within it, but deleting
 * whole trailing lines leaves a shorter, still valid chain. Pinning `headHash`
 * elsewhere (a report, a commit message) is what makes truncation visible.
 */

/** `prevHash` of the first chained line: 64 zeros, never a real digest. */
export const GENESIS_HASH = "0".repeat(64);

const HEX64 = /^[0-9a-f]{64}$/;

/** A recorded event that carries its place in the chain. */
export type ChainedEvent = LogEvent & { prevHash: string; hash: string };

/**
 * Deterministic JSON: object keys sorted, no whitespace. Two events that differ
 * only in key order (a re-serialisation) hash the same; any value change does not.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/** The event without its chain fields: what the hash actually covers. */
function chainBody(event: LogEvent): Record<string, unknown> {
  const body: Record<string, unknown> = { ...(event as unknown as Record<string, unknown>) };
  delete body.hash;
  delete body.prevHash;
  return body;
}

/** SHA-256 over the previous hash and the canonical event body. */
export function computeEventHash(prevHash: string, event: LogEvent): string {
  return createHash("sha256")
    .update(prevHash)
    .update("\n")
    .update(canonicalJson(chainBody(event)))
    .digest("hex");
}

/** Return the event sealed with its chain fields; existing chain fields are replaced. */
export function sealEvent(event: LogEvent, prevHash: string): ChainedEvent {
  const hash = computeEventHash(prevHash, event);
  return { ...chainBody(event), prevHash, hash } as ChainedEvent;
}

/** Seal every event as one chain starting from the genesis hash. */
export function chainEvents(events: readonly LogEvent[]): ChainedEvent[] {
  const out: ChainedEvent[] = [];
  let prev = GENESIS_HASH;
  for (const event of events) {
    const sealed = sealEvent(event, prev);
    out.push(sealed);
    prev = sealed.hash;
  }
  return out;
}

export type ChainIssueKind = "corrupt" | "missing-hash" | "prev-mismatch" | "hash-mismatch";

export interface ChainIssue {
  /** 1-based line number in the file. */
  line: number;
  kind: ChainIssueKind;
  detail: string;
}

export interface ChainVerification {
  /** No issue found. A file with no hashes at all is `ok` with `chained: 0`. */
  ok: boolean;
  /** Non-empty lines examined. */
  lines: number;
  /** Lines covered by a hash chain. */
  chained: number;
  /** Lines before the chain began (a log written before AU-87). */
  unchained: number;
  /** Hash of the last chained line; pin it to detect a truncated tail later. */
  headHash?: string;
  issues: ChainIssue[];
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/**
 * Recompute the chain from the raw file content. Every issue carries the line
 * it was found at, so a broken log points at where trust ends instead of only
 * saying that something is wrong.
 */
export function verifyLogChain(content: string): ChainVerification {
  const lines = content.split("\n");
  let total = 0;
  let chained = 0;
  let unchained = 0;
  let headHash: string | undefined;
  let prev: string | undefined;
  let prevLine: number | undefined;
  const issues: ChainIssue[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw) continue;
    const line = i + 1;
    total += 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      // Keep `prev`: the next line still names this line's (unreadable) hash,
      // so it is reported where the break shows up rather than two lines later.
      issues.push({ line, kind: "corrupt", detail: `not valid JSON (${err instanceof Error ? err.message : String(err)})` });
      continue;
    }
    if (!isRecord(parsed)) {
      issues.push({ line, kind: "corrupt", detail: "not a JSON object" });
      continue;
    }

    const hash = parsed.hash;
    const prevHash = parsed.prevHash;
    if (hash === undefined) {
      // Unchained lines before the first hash are a legacy prefix; an unchained
      // line inside an active chain means a line was replaced without the chain.
      if (prev !== undefined) {
        // Leave `prev` alone: the following chained line still points at the
        // last chained line before the injected one, and should verify.
        issues.push({
          line,
          kind: "missing-hash",
          detail: "line has no hash inside a hash chain (an event was replaced or appended without the chain)",
        });
      }
      unchained += 1;
      continue;
    }
    if (typeof hash !== "string" || !HEX64.test(hash) || typeof prevHash !== "string" || !HEX64.test(prevHash)) {
      issues.push({ line, kind: "hash-mismatch", detail: "hash or prevHash is not a 64-character hex string" });
      continue;
    }

    const expectedPrev = prev ?? GENESIS_HASH;
    if (prevHash !== expectedPrev) {
      issues.push({
        line,
        kind: "prev-mismatch",
        detail:
          prev === undefined
            ? "hash chain starts without the genesis prevHash"
            : `prevHash does not match line ${prevLine}'s hash (an event was removed, inserted or reordered)`,
      });
    }
    const expected = computeEventHash(prevHash, parsed as unknown as LogEvent);
    if (hash !== expected) {
      issues.push({ line, kind: "hash-mismatch", detail: "content does not match its recorded hash (the event was edited after it was written)" });
    }
    chained += 1;
    headHash = hash;
    prev = hash;
    prevLine = line;
  }

  return {
    ok: issues.length === 0,
    lines: total,
    chained,
    unchained,
    ...(headHash !== undefined ? { headHash } : {}),
    issues,
  };
}