import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SemanticMemoryStore } from "./semantic-store.js";

/**
 * Full-store snapshot (design 14 §8). AU-74 adds the one trigger Dream needs —
 * a snapshot before every `--apply` — so a bad adoption can always be rolled
 * back. Full rollback (`--memory-rollback`) and retention pruning land in
 * AU-75; this module is their home so the snapshot format stays stable.
 */

/** Make a timestamp and reason safe for a filename. */
function sanitizeReason(reason: string): string {
  return reason.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "snapshot";
}

/**
 * Write the store's current entries to `versions/<ts>-<reason>.jsonl` (next to
 * the memory file) and return the absolute path. Never mutates the store.
 */
export function snapshotStore(store: SemanticMemoryStore, reason: string): string {
  const dir = join(dirname(store.path), "versions");
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(dir, `${ts}-${sanitizeReason(reason)}.jsonl`);
  const content =
    store.memories.length === 0 ? "" : `${store.memories.map((e) => JSON.stringify(e)).join("\n")}\n`;
  writeFileSync(file, content);
  return file;
}
