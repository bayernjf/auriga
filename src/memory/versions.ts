import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SemanticMemoryStore } from "./semantic-store.js";
import type { SemanticMemory } from "./types.js";

/**
 * Full-store snapshot and rollback (design 14 §8). Snapshots are written on the
 * three sanctioned triggers — `--apply`, batch forget, schema migration — and
 * rolled back by `--memory-rollback <snapshot>`. Rollback snapshots the current
 * state first, so a rollback is itself reversible; there is no per-entry merge
 * (a half-rolled-back state would be worse than an all-or-nothing replace).
 */

/** How many snapshots to keep; older ones are pruned (local, not infinite). */
export const SNAPSHOT_KEEP = 20;

/** Make a timestamp and reason safe for a filename. */
function sanitizeReason(reason: string): string {
  return reason.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "snapshot";
}

/** The `versions/` directory that sits next to the memory file. */
function versionsDir(store: SemanticMemoryStore): string {
  return join(dirname(store.path), "versions");
}

/**
 * Write the store's current entries to `versions/<ts>-<reason>.jsonl` (next to
 * the memory file), prune to the last `keep`, and return the absolute path.
 * Never mutates the store's entries.
 */
export function snapshotStore(store: SemanticMemoryStore, reason: string): string {
  const dir = versionsDir(store);
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(dir, `${ts}-${sanitizeReason(reason)}.jsonl`);
  const content =
    store.memories.length === 0 ? "" : `${store.memories.map((e) => JSON.stringify(e)).join("\n")}\n`;
  writeFileSync(file, content);
  pruneSnapshots(store, SNAPSHOT_KEEP);
  return file;
}

/** All snapshots for a store, oldest first (the timestamp prefix sorts by time). */
export function listSnapshots(store: SemanticMemoryStore): string[] {
  const dir = versionsDir(store);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .map((name) => join(dir, name));
}

/** Drop the oldest snapshots past `keep`, returning the removed paths. */
export function pruneSnapshots(store: SemanticMemoryStore, keep = SNAPSHOT_KEEP): string[] {
  const files = listSnapshots(store);
  const excess = files.slice(0, Math.max(0, files.length - keep));
  for (const file of excess) rmSync(file, { force: true });
  return excess;
}

/** Read a snapshot back into memory entries (fail-closed on a corrupt line). */
export function readSnapshot(path: string): SemanticMemory[] {
  const lines = readFileSync(path, "utf8").split("\n");
  const out: SemanticMemory[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as SemanticMemory);
    } catch (e) {
      throw new Error(`corrupt snapshot at ${path}:${i + 1}: ${(e as Error).message}`);
    }
  }
  return out;
}

export interface RollbackResult {
  /** The pre-rollback snapshot, so this rollback is itself reversible. */
  preRollbackPath: string;
  /** Number of entries restored from the target snapshot. */
  restored: number;
}

/**
 * Replace the store with a snapshot's contents. The target is read before the
 * pre-rollback snapshot is taken, so pruning can never drop the snapshot we are
 * about to restore.
 */
export function rollbackToSnapshot(store: SemanticMemoryStore, snapshotPath: string): RollbackResult {
  const entries = readSnapshot(snapshotPath);
  const preRollbackPath = snapshotStore(store, "pre-rollback");
  store.rewrite(entries);
  return { preRollbackPath, restored: entries.length };
}
