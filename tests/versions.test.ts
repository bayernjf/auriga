import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SemanticMemoryStore, migrateMemory } from "../src/memory/semantic-store.js";
import {
  listSnapshots,
  pruneSnapshots,
  rollbackToSnapshot,
  snapshotStore,
  SNAPSHOT_KEEP,
} from "../src/memory/versions.js";

function makeStore(): SemanticMemoryStore {
  const dir = mkdtempSync(join(tmpdir(), "auriga-versions-"));
  return SemanticMemoryStore.create(join(dir, "memory.jsonl"));
}

function seed(store: SemanticMemoryStore, n: number): void {
  for (let i = 0; i < n; i++) {
    store.append(migrateMemory({ id: `m${i}`, content: `lesson ${i}`, source: "s", createdAt: "2026-01-01" }));
  }
}

describe("snapshotStore", () => {
  it("writes a snapshot next to the store and lists it", () => {
    const store = makeStore();
    seed(store, 2);
    const path = snapshotStore(store, "apply");

    expect(existsSync(path)).toBe(true);
    expect(path).toContain("-apply.jsonl");
    expect(listSnapshots(store)).toEqual([path]);
    expect(readFileSync(path, "utf8")).toBe(
      `${store.memories.map((e) => JSON.stringify(e)).join("\n")}\n`,
    );
  });

  it("writes an empty snapshot for an empty store", () => {
    const store = makeStore();
    const path = snapshotStore(store, "apply");
    expect(readFileSync(path, "utf8")).toBe("");
  });
});

describe("rollbackToSnapshot", () => {
  it("restores the store byte-for-byte to the snapshot", () => {
    const store = makeStore();
    seed(store, 2);
    const snap = snapshotStore(store, "before");

    // Diverge: add a third entry and supersede the first.
    store.rewrite([
      { ...store.memories[0]!, status: "superseded" },
      store.memories[1]!,
      migrateMemory({ id: "m2", content: "lesson 2", source: "s", createdAt: "2026-01-02" }),
    ]);
    expect(store.memories).toHaveLength(3);

    const result = rollbackToSnapshot(store, snap);

    expect(result.restored).toBe(2);
    expect(readFileSync(store.path, "utf8")).toBe(readFileSync(snap, "utf8"));
    expect(SemanticMemoryStore.load(store.path).memories).toHaveLength(2);
  });

  it("snapshots the pre-rollback state so the rollback is reversible", () => {
    const store = makeStore();
    seed(store, 1);
    const snap = snapshotStore(store, "before");
    store.append(migrateMemory({ id: "extra", content: "extra", source: "s", createdAt: "2026-01-02" }));

    const result = rollbackToSnapshot(store, snap);

    expect(existsSync(result.preRollbackPath)).toBe(true);
    expect(result.preRollbackPath).toContain("-pre-rollback.jsonl");
    // pre-rollback captured the diverged state (2 entries), not the target (1).
    expect(readFileSync(result.preRollbackPath, "utf8").split("\n").filter(Boolean)).toHaveLength(2);
  });

  it("throws on a corrupt snapshot line", () => {
    const store = makeStore();
    seed(store, 1);
    const dir = join(dirname(store.path), "versions");
    mkdirSync(dir, { recursive: true });
    const bad = join(dir, "2026-12-25T00-00-00-000Z-bad.jsonl");
    writeFileSync(bad, "{not json}\n");
    expect(() => rollbackToSnapshot(store, bad)).toThrow(/corrupt snapshot/);
  });
});

describe("pruneSnapshots", () => {
  it("keeps the last 20 and removes older ones", () => {
    const store = makeStore();
    const dir = join(dirname(store.path), "versions");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 25; i++) {
      writeFileSync(join(dir, `2026-12-25T01-00-00-${String(i).padStart(3, "0")}Z-manual.jsonl`), "");
    }

    const removed = pruneSnapshots(store, SNAPSHOT_KEEP);

    expect(removed).toHaveLength(5);
    const left = listSnapshots(store);
    expect(left).toHaveLength(20);
    // The 5 oldest (…000… through …004…) are gone.
    expect(left[0]).toContain("005Z");
  });
});
