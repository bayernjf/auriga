import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { SemanticMemoryStore, migrateMemory } from "../src/memory/semantic-store.js";
import { parseMemories, runDream, listLogFiles, runDreamBatch, type DreamReviewer } from "../src/memory/dream.js";
import type { ModelAdapter } from "../src/model/adapter.js";

const memoryModel: ModelAdapter = {
  generate: async () => ({
    role: "assistant",
    content: JSON.stringify(["lesson one", "lesson two"]),
  }),
};

describe("SemanticMemoryStore", () => {
  it("round-trips appended memories through disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-memory-"));
    const path = join(dir, "memory.jsonl");
    const store = SemanticMemoryStore.create(path);
    store.append(migrateMemory({ id: "1", content: "lesson a", source: "s", createdAt: "t" }));

    expect(store.memories).toHaveLength(1);
    const reloaded = SemanticMemoryStore.load(path);
    expect(reloaded.memories).toHaveLength(1);
    expect(reloaded.memories[0]!.content).toBe("lesson a");
  });

  it("loads a missing file as an empty store", () => {
    const store = SemanticMemoryStore.load(join(tmpdir(), "definitely-missing.jsonl"));
    expect(store.memories).toEqual([]);
  });

  it("throws on a corrupt line with the line number", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-memory-corrupt-"));
    const path = join(dir, "memory.jsonl");
    writeFileSync(path, "{not json}\n");
    expect(() => SemanticMemoryStore.load(path)).toThrow(/corrupt memory store/);
  });
});

describe("parseMemories", () => {
  it("parses a JSON array of strings", () => {
    expect(parseMemories('["a", "b"]')).toEqual(["a", "b"]);
  });

  it("tolerates markdown fences", () => {
    expect(parseMemories('```json\n["a"]\n```')).toEqual(["a"]);
  });

  it("returns [] for unparseable or non-array text", () => {
    expect(parseMemories("no array here")).toEqual([]);
    expect(parseMemories('{"not":"array"}')).toEqual([]);
  });

  it("drops non-strings and empty strings", () => {
    expect(parseMemories('["a", 1, "", null]')).toEqual(["a"]);
  });
});

describe("runDream", () => {
  it("persists only reviewer-approved memories", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-"));
    const logFile = join(dir, "run.jsonl");
    writeFileSync(
      logFile,
      [
        JSON.stringify({ type: "goal", message: { role: "user", content: "build x" } }),
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: "done" } }),
        JSON.stringify({ type: "termination", term: { reason: "completed", turns: 1, lastOutput: "done" } }),
        "",
      ].join("\n"),
    );

    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const decisions: boolean[] = [true, false];
    const reviewer: DreamReviewer = async () => decisions.shift() ?? false;

    const result = await runDream({ logFile, model: memoryModel, store, reviewer });

    expect(result.proposed).toBe(2);
    expect(result.approved).toBe(1);
    expect(result.rejected).toBe(1);
    expect(store.memories).toHaveLength(1);
    expect(store.memories[0]!.content).toBe("lesson one");
    expect(store.memories[0]!.source).toBe(logFile);

    const reloaded = SemanticMemoryStore.load(join(dir, "memory.jsonl"));
    expect(reloaded.memories).toHaveLength(1);
  });

  it("writes nothing when the model returns no memories", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-empty-"));
    const logFile = join(dir, "run.jsonl");
    writeFileSync(logFile, JSON.stringify({ type: "goal", message: { role: "user", content: "hi" } }) + "\n");

    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const emptyModel: ModelAdapter = { generate: async () => ({ role: "assistant", content: "[]" }) };
    const reviewer: DreamReviewer = async () => true;

    const result = await runDream({ logFile, model: emptyModel, store, reviewer });
    expect(result.proposed).toBe(0);
    expect(result.approved).toBe(0);
    expect(store.memories).toHaveLength(0);
  });
});

describe("listLogFiles", () => {
  it("lists only *.jsonl, sorted by name", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-list-"));
    writeFileSync(join(dir, "b.jsonl"), "");
    writeFileSync(join(dir, "a.jsonl"), "");
    writeFileSync(join(dir, "notes.txt"), "");

    expect(listLogFiles(dir).map((p) => basename(p))).toEqual(["a.jsonl", "b.jsonl"]);
  });
});

describe("runDreamBatch", () => {
  it("consolidates every *.jsonl and aggregates counts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-batch-"));
    writeFileSync(join(dir, "a.jsonl"), JSON.stringify({ type: "goal", message: { role: "user", content: "x" } }) + "\n");
    writeFileSync(join(dir, "b.jsonl"), JSON.stringify({ type: "goal", message: { role: "user", content: "y" } }) + "\n");
    writeFileSync(join(dir, "skip.txt"), "not a log");

    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const reviewer: DreamReviewer = async () => true;

    const result = await runDreamBatch({ logDir: dir, model: memoryModel, store, reviewer });

    expect(result.files).toBe(2);
    expect(result.proposed).toBe(4);
    expect(result.approved).toBe(4);
    expect(result.rejected).toBe(0);
    expect(store.memories).toHaveLength(4);
  });

  it("returns zero counts for an empty directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-batch-empty-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const reviewer: DreamReviewer = async () => true;

    const result = await runDreamBatch({ logDir: dir, model: memoryModel, store, reviewer });
    expect(result.files).toBe(0);
    expect(result.proposed).toBe(0);
    expect(result.approved).toBe(0);
    expect(store.memories).toHaveLength(0);
  });
});
