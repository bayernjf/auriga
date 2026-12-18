import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hashContent,
  migrateMemory,
  normalizeContent,
  SemanticMemoryStore,
} from "../src/memory/semantic-store.js";
import { renderMemoryIndex } from "../src/memory/index-render.js";
import { composeSystemPrompt } from "../src/context/system-prompt.js";
import type { StoredMemoryLine } from "../src/memory/types.js";

function mem(overrides: StoredMemoryLine) {
  return migrateMemory(overrides);
}

const userMemory = mem({
  id: "m_7f3a",
  type: "user",
  content: "用户要求所有回答附信心指数与来源",
  source: "/logs/a.jsonl",
  createdAt: "2026-12-02T10:00:00.000Z",
});
const projectMemory = mem({
  id: "m_2b91",
  type: "project",
  content: "auriga CI 不 checkout 兄弟仓，不能依赖 file: 依赖",
  source: "/logs/b.jsonl",
  createdAt: "2026-12-08T10:00:00.000Z",
});
const techniqueMemory = mem({
  id: "m_c40d",
  type: "technique",
  content: "vitest 测真实定时器时优先加大延时，不用 fake timers",
  source: "/logs/c.jsonl",
  createdAt: "2026-12-01T10:00:00.000Z",
});

describe("schema v2 migration", () => {
  it("fills v1 fields in memory and leaves the file untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-mem-v1-"));
    const path = join(dir, "memory.jsonl");
    const v1Line = JSON.stringify({ id: "old-1", content: "keep it simple", source: "/logs/x.jsonl", createdAt: "2026-01-01T00:00:00.000Z" });
    writeFileSync(path, `${v1Line}\n`);
    const before = readFileSync(path, "utf8");

    const store = SemanticMemoryStore.load(path);
    const [entry] = store.memories;

    expect(entry!.type).toBe("technique");
    expect(entry!.status).toBe("active");
    expect(entry!.hash).toBe(hashContent("keep it simple"));
    expect(entry!.provenance).toEqual({ logPath: "/logs/x.jsonl" });
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("normalises whitespace before hashing", () => {
    expect(normalizeContent("  a   b \n c ")).toBe("a b c");
    expect(hashContent("a  b")).toBe(hashContent(" a b "));
  });

  it("keeps an unknown type/status from a hand-written file out of the enum", () => {
    const entry = migrateMemory({ id: "x", content: "c", type: "weird" as never, status: "bogus" as never });
    expect(entry.type).toBe("technique");
    expect(entry.status).toBe("active");
  });
});

describe("store round-trip", () => {
  it("writes v2 entries and loads them back unchanged", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-mem-rt-"));
    const path = join(dir, "memory.jsonl");
    const store = SemanticMemoryStore.create(path);
    store.append(mem({ id: "rt-1", type: "project", content: "先跑测试再提交", source: "/logs/r.jsonl", createdAt: "2026-12-09T00:00:00.000Z" }));

    const reloaded = SemanticMemoryStore.load(path);
    expect(reloaded.memories).toEqual(store.memories);
    expect(reloaded.memories[0]?.type).toBe("project");
    expect(reloaded.memories[0]?.status).toBe("active");
  });
});

describe("renderMemoryIndex", () => {
  it("returns zero bytes for an empty store", () => {
    expect(renderMemoryIndex([])).toBe("");
    expect(renderMemoryIndex([mem({ id: "n", content: "c", status: "superseded" })])).toBe("");
  });

  it("renders the documented shape and stays under 1 KB for three entries", () => {
    const text = renderMemoryIndex([userMemory, projectMemory, techniqueMemory]);
    expect(text).toBe(
      [
        "# Memory index · 3 active · 2026-12-08",
        "",
        "## user (1)",
        "",
        "- [m_7f3a] 用户要求所有回答附信心指数与来源 (2026-12-02)",
        "",
        "## project (1)",
        "",
        "- [m_2b91] auriga CI 不 checkout 兄弟仓，不能依赖 file: 依赖 (2026-12-08)",
        "",
        "## technique (1)",
        "",
        "- [m_c40d] vitest 测真实定时器时优先加大延时，不用 fake timers (2026-12-01)",
      ].join("\n"),
    );
    expect(Buffer.byteLength(text, "utf8")).toBeLessThan(1024);
  });

  it("orders by type priority, then newest first", () => {
    const older = mem({ id: "t1", type: "technique", content: "older", createdAt: "2026-01-01T00:00:00.000Z" });
    const newer = mem({ id: "t2", type: "technique", content: "newer", createdAt: "2026-02-01T00:00:00.000Z" });
    const text = renderMemoryIndex([older, newer, userMemory]);
    expect(text.indexOf("## user")).toBeLessThan(text.indexOf("## technique"));
    expect(text.indexOf("newer")).toBeLessThan(text.indexOf("older"));
  });

  it("trims to the line budget and says how many are hidden", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      mem({ id: `t${i}`, type: "technique", content: `lesson ${i}`, createdAt: `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z` }),
    );
    const text = renderMemoryIndex(many, { maxLines: 12 });
    expect(text.split("\n").length).toBeLessThanOrEqual(12);
    expect(text).toMatch(/… 另有 \d+ 条，用 read_memory 搜索/);
  });

  it("trims to the byte budget", () => {
    const long = Array.from({ length: 10 }, (_, i) =>
      mem({ id: `b${i}`, type: "technique", content: "x".repeat(400), createdAt: "2026-01-01T00:00:00.000Z" }),
    );
    const text = renderMemoryIndex(long, { maxBytes: 2048 });
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(2048);
  });
});

describe("composeSystemPrompt with memory", () => {
  it("adds nothing when the index is empty", () => {
    expect(composeSystemPrompt({ base: "BASE" })).toBe("BASE");
    expect(composeSystemPrompt({ base: "BASE", memoryIndex: "   " })).toBe("BASE");
  });

  it("places the index after AGENTS.md and before what the host appends", () => {
    const text = composeSystemPrompt({
      base: "BASE",
      agentsMd: "AGENTS",
      memoryIndex: renderMemoryIndex([userMemory]),
      appended: "HOST",
    });
    expect(text.indexOf("BASE")).toBeLessThan(text.indexOf("AGENTS"));
    expect(text.indexOf("AGENTS")).toBeLessThan(text.indexOf("Memory (index only"));
    expect(text.indexOf("Memory (index only")).toBeLessThan(text.indexOf("HOST"));
  });
});