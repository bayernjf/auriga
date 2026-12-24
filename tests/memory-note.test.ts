import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SemanticMemoryStore, migrateMemory } from "../src/memory/semantic-store.js";
import { makeMemoryNoteTool } from "../src/memory/note.js";
import { makeReadMemoryTool, queryMemories } from "../src/memory/read-memory.js";
import { contentTokens, jaccard, similarity } from "../src/memory/dedupe.js";
import { makeMemoryPlugin } from "../src/memory/plugin.js";
import { renderMemoryIndex } from "../src/memory/index-render.js";
import { MapPluginHost } from "../src/plugin/host.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MockAdapter } from "../src/model/mock.js";
import type { Tool, ToolContext } from "../src/types.js";

function freshStore(): { store: SemanticMemoryStore; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "auriga-memnote-"));
  const path = join(dir, "memory.jsonl");
  return { store: SemanticMemoryStore.create(path), path };
}

const ctx: ToolContext = { cwd: "/tmp", sessionId: "sess-1", turn: 3 };

describe("content similarity", () => {
  it("uses words for Latin text and 2-grams for CJK", () => {
    expect(contentTokens("Always test before build").size).toBe(4);
    expect([...contentTokens("测试驱动开发")].sort()).toEqual(["测试", "试驱", "驱动", "动开", "开发"].sort());
    expect(similarity("always test before build", "always test before build now")).toBe(0.8);
    expect(jaccard(new Set(), new Set())).toBe(1);
    expect(jaccard(new Set(["a"]), new Set())).toBe(0);
  });
});

describe("memory_note", () => {
  it("is a D1 tool and fails without session provenance", async () => {
    const { store, path } = freshStore();
    const tool = makeMemoryNoteTool(store);
    expect(tool.name).toBe("memory_note");
    expect(tool.dangerLevel).toBe(1);
    const result = await tool.execute({ content: "use edit_file" }, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("sessionId");
    // Nothing was written.
    expect(existsSync(path)).toBe(false);
    expect(store.memories).toHaveLength(0);
  });

  it("writes unverified with provenance and never active", async () => {
    const { store, path } = freshStore();
    const tool = makeMemoryNoteTool(store);
    const result = await tool.execute({ content: "prefer edit_file over rewrite", type: "technique" }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output).toContain("unverified");
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as {
      status: string;
      provenance: { sessionId: string; turn: number };
      type: string;
    };
    expect(entry.status).toBe("unverified");
    expect(entry.provenance).toEqual({ sessionId: "sess-1", turn: 3 });
    expect(entry.type).toBe("technique");
    expect(renderMemoryIndex(store.memories)).toBe("");
  });

  it("rejects a bad type", async () => {
    const { store } = freshStore();
    const result = await makeMemoryNoteTool(store).execute({ content: "x", type: "nope" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("type must be one of");
  });

  it("returns already-known for the same hash without appending", async () => {
    const { store, path } = freshStore();
    const tool = makeMemoryNoteTool(store);
    await tool.execute({ content: "avoid  rm -rf" }, ctx);
    const second = await tool.execute({ content: "avoid rm -rf" }, ctx);
    expect(second.ok).toBe(true);
    expect(second.output).toContain("already-known");
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("marks a near duplicate as disputed", async () => {
    const { store } = freshStore();
    const tool = makeMemoryNoteTool(store);
    await tool.execute({ content: "always test before build" }, ctx);
    const second = await tool.execute({ content: "always test before build now" }, ctx);
    expect(second.ok).toBe(true);
    expect(second.output).toContain("disputed");
    expect(store.memories.map((m) => m.status)).toEqual(["unverified", "disputed"]);
  });

  it("is registered by the memory plugin alongside read_memory", async () => {
    const { store } = freshStore();
    const registry = new MapToolRegistry();
    makeMemoryPlugin(store).register(new MapPluginHost(registry));
    expect(registry.list().map((t) => t.name).sort()).toEqual(["memory_note", "read_memory"]);
  });
});

describe("read_memory filters and history", () => {
  function seeded(): SemanticMemoryStore {
    const dir = mkdtempSync(join(tmpdir(), "auriga-readmem-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    store.append(
      migrateMemory({ id: "old", content: "use tabs", source: "a", createdAt: "2026-01-01", status: "superseded", updatedAt: "2026-01-03", type: "technique" }),
    );
    store.append(
      migrateMemory({ id: "new", content: "use spaces", source: "b", createdAt: "2026-01-02", supersedes: ["old"], type: "project" }),
    );
    store.append(
      migrateMemory({ id: "draft", content: "maybe use tabs", source: "c", createdAt: "2026-01-04", status: "unverified", type: "technique" }),
    );
    return store;
  }

  it("filters by type and status", () => {
    const store = seeded();
    expect(queryMemories(store, { type: "project" }).map((m) => m.id)).toEqual(["new"]);
    expect(queryMemories(store, { status: "all", type: "technique" }).map((m) => m.id)).toEqual(["draft", "old"]);
    expect(queryMemories(store, { status: "unverified" }).map((m) => m.id)).toEqual(["draft"]);
  });

  it("looks up by id and returns history chains", () => {
    const store = seeded();
    expect(queryMemories(store, { id: "new" }).map((m) => m.id)).toEqual(["new"]);
    expect(queryMemories(store, { id: "missing" })).toEqual([]);
    expect(queryMemories(store, { id: "new", history: true }).map((m) => m.id)).toEqual(["old", "new"]);
  });

  it("tool validates inputs and shows status for non-active entries", async () => {
    const store = seeded();
    const tool = makeReadMemoryTool(store);
    const unverified = await tool.execute({ status: "all" }, ctx);
    expect(unverified.ok).toBe(true);
    expect(unverified.output).toContain("(unverified)");
    expect(unverified.output).toContain("(superseded)");

    expect((await tool.execute({ query: 1 }, ctx)).ok).toBe(false);
    expect((await tool.execute({ type: "nope" }, ctx)).ok).toBe(false);
    expect((await tool.execute({ status: "weird" }, ctx)).ok).toBe(false);
    expect((await tool.execute({ id: 3 }, ctx)).ok).toBe(false);
    expect((await tool.execute({ limit: 0 }, ctx)).ok).toBe(false);
    expect((await tool.execute({ history: "yes" }, ctx)).ok).toBe(false);
  });
});

describe("session coordinates in the loop", () => {
  it("passes sessionId and the current turn to tools", async () => {
    const seen: ToolContext[] = [];
    const spy: Tool = {
      name: "spy",
      description: "records context",
      inputSchema: { type: "object", properties: {} },
      async execute(_input, context) {
        seen.push({ ...context });
        return { ok: true, output: "ok", truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(spy);
    const model = new MockAdapter([
      { role: "assistant", content: "", toolCalls: [{ id: "c", name: "spy", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ]);
    const log = new InMemoryEventLog();
    const deps = {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 8000 },
      sessionId: "sess-42",
      log,
    };
    await runAgentLoop("go", deps);
    expect(seen[0]?.sessionId).toBe("sess-42");
    expect(seen[0]?.turn).toBe(1);
  });
});