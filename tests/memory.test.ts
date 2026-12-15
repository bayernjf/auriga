import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SemanticMemoryStore, migrateMemory } from "../src/memory/semantic-store.js";
import { makeReadMemoryTool, searchMemories } from "../src/memory/read-memory.js";

function makeStore(): SemanticMemoryStore {
  const dir = mkdtempSync(join(tmpdir(), "auriga-memtool-"));
  const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
  store.append(migrateMemory({ id: "1", content: "avoid rm -rf", source: "a", createdAt: "2026-01-01" }));
  store.append(migrateMemory({ id: "2", content: "prefer atomic writes", source: "b", createdAt: "2026-01-02" }));
  store.append(migrateMemory({ id: "3", content: "always test before build", source: "c", createdAt: "2026-01-03" }));
  return store;
}

describe("searchMemories", () => {
  it("returns newest-first when no query is given", () => {
    const found = searchMemories(makeStore());
    expect(found.map((m) => m.content)).toEqual([
      "always test before build",
      "prefer atomic writes",
      "avoid rm -rf",
    ]);
  });

  it("matches a query by case-insensitive substring", () => {
    expect(searchMemories(makeStore(), "TEST").map((m) => m.content)).toEqual(["always test before build"]);
    expect(searchMemories(makeStore(), "atomic").map((m) => m.content)).toEqual(["prefer atomic writes"]);
  });

  it("respects the limit", () => {
    expect(searchMemories(makeStore(), undefined, 2)).toHaveLength(2);
  });

  it("returns [] for an empty store or no match", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-memtool-empty-"));
    const empty = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    expect(searchMemories(empty)).toEqual([]);
    expect(searchMemories(makeStore(), "nonexistent")).toEqual([]);
  });
});

describe("read_memory tool", () => {
  it("is a D0 read-only tool", () => {
    const tool = makeReadMemoryTool(makeStore());
    expect(tool.name).toBe("read_memory");
    expect(tool.dangerLevel).toBe(0);
  });

  it("returns formatted matches for a query", async () => {
    const tool = makeReadMemoryTool(makeStore());
    const result = await tool.execute({ query: "test" }, { cwd: "/tmp" });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("always test before build");
  });

  it("lists recent memories when query is omitted", async () => {
    const tool = makeReadMemoryTool(makeStore());
    const result = await tool.execute({}, { cwd: "/tmp" });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("always test before build");
  });

  it("rejects a non-string query", async () => {
    const tool = makeReadMemoryTool(makeStore());
    const result = await tool.execute({ query: 123 }, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("query must be a string");
  });

  it("reports no memories found on an empty store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-memtool-none-"));
    const tool = makeReadMemoryTool(SemanticMemoryStore.create(join(dir, "memory.jsonl")));
    const result = await tool.execute({}, { cwd: "/tmp" });
    expect(result.ok).toBe(true);
    expect(result.output).toBe("(no memories found)");
  });
});
