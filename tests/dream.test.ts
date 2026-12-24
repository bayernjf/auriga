import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { SemanticMemoryStore, migrateMemory } from "../src/memory/semantic-store.js";
import {
  applyDream,
  listLogFiles,
  parseProposals,
  proposeDream,
  renderProposalDiff,
  writeProposalDir,
  type DreamReviewer,
} from "../src/memory/dream.js";
import type { DreamProposal } from "../src/memory/types.js";
import type { ModelAdapter } from "../src/model/adapter.js";

/** A model that returns two event-indexed proposals (eventIndex 0 and 1). */
const proposalModel: ModelAdapter = {
  generate: async () => ({
    role: "assistant",
    content: JSON.stringify([
      { content: "lesson one", type: "technique", confidence: "high", sources: [{ eventIndex: 0, quote: "build x" }], supersedes: [] },
      { content: "lesson two", type: "project", sources: [{ eventIndex: 1 }], supersedes: [] },
    ]),
  }),
};

function writeLog(dir: string, name = "run.jsonl"): string {
  const logFile = join(dir, name);
  writeFileSync(
    logFile,
    [
      JSON.stringify({ type: "goal", message: { role: "user", content: "build x" } }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: "done" } }),
      JSON.stringify({ type: "termination", term: { reason: "completed", turns: 1, lastOutput: "done" } }),
      "",
    ].join("\n"),
  );
  return logFile;
}

const proposal = (over: Partial<DreamProposal> = {}): DreamProposal => ({
  content: "a lesson",
  type: "technique",
  sources: [{ logPath: "/x/log.jsonl", eventIndex: 0 }],
  supersedes: [],
  ...over,
});

describe("SemanticMemoryStore", () => {
  it("round-trips appended memories through disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-memory-"));
    const path = join(dir, "memory.jsonl");
    const store = SemanticMemoryStore.create(path);
    store.append(migrateMemory({ id: "1", content: "lesson a", source: "s", createdAt: "t" }));

    expect(store.memories).toHaveLength(1);
    expect(store.path).toBe(path);
    const reloaded = SemanticMemoryStore.load(path);
    expect(reloaded.memories).toHaveLength(1);
    expect(reloaded.memories[0]!.content).toBe("lesson a");
  });

  it("rewrite replaces the whole store and persists", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-memory-rewrite-"));
    const path = join(dir, "memory.jsonl");
    const store = SemanticMemoryStore.create(path);
    const a = migrateMemory({ id: "1", content: "old", source: "s", createdAt: "t" });
    const b = migrateMemory({ id: "2", content: "new", source: "s", createdAt: "t" });
    store.append(a);
    store.rewrite([{ ...a, status: "superseded" }, b]);

    expect(store.memories).toHaveLength(2);
    const reloaded = SemanticMemoryStore.load(path);
    expect(reloaded.memories).toHaveLength(2);
    expect(reloaded.memories[0]!.status).toBe("superseded");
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

describe("parseProposals", () => {
  const logPath = "/x/sessions/abc.jsonl";

  it("parses a JSON array of proposal objects and attaches logPath", () => {
    const { proposals, droppedNoSources } = parseProposals(
      JSON.stringify([{ content: "a", type: "technique", sources: [{ eventIndex: 2, quote: "q" }], supersedes: [] }]),
      logPath,
      10,
    );
    expect(droppedNoSources).toBe(0);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.content).toBe("a");
    expect(proposals[0]!.sources).toEqual([{ logPath, eventIndex: 2, quote: "q" }]);
  });

  it("tolerates markdown fences", () => {
    const { proposals } = parseProposals(
      '```json\n[{"content":"a","type":"technique","sources":[{"eventIndex":0}]}]\n```',
      logPath,
      10,
    );
    expect(proposals).toHaveLength(1);
  });

  it("returns empty for unparseable or non-array text", () => {
    expect(parseProposals("no array here", logPath).proposals).toEqual([]);
    expect(parseProposals('{"not":"array"}', logPath).proposals).toEqual([]);
  });

  it("drops candidates with no surviving sources and counts them", () => {
    const { proposals, droppedNoSources } = parseProposals(
      JSON.stringify([
        { content: "no sources", type: "technique", sources: [] },
        { content: "bad index", type: "technique", sources: [{ eventIndex: "x" }] },
        { content: "out of range", type: "technique", sources: [{ eventIndex: 99 }] },
        { content: "valid", type: "technique", sources: [{ eventIndex: 1 }] },
      ]),
      logPath,
      3,
    );
    expect(droppedNoSources).toBe(3);
    expect(proposals.map((p) => p.content)).toEqual(["valid"]);
  });

  it("drops candidates with empty content or invalid type", () => {
    const { proposals } = parseProposals(
      JSON.stringify([
        { content: "", type: "technique", sources: [{ eventIndex: 0 }] },
        { content: "bad type", type: "bogus", sources: [{ eventIndex: 0 }] },
        { content: "ok", type: "project", sources: [{ eventIndex: 0 }] },
      ]),
      logPath,
      5,
    );
    expect(proposals.map((p) => p.content)).toEqual(["ok"]);
  });
});

describe("proposeDream", () => {
  it("writes proposal.jsonl + diff.md and never touches the store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-propose-"));
    const logFile = writeLog(dir);
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const outDir = join(dir, "dream-out");

    const result = await proposeDream({ model: proposalModel, outDir, store, logFile });

    expect(result.proposals).toHaveLength(2);
    expect(result.droppedNoSources).toBe(0);
    expect(store.memories).toHaveLength(0);
    expect(readFileSync(join(outDir, "proposal.jsonl"), "utf8").split("\n").filter(Boolean)).toHaveLength(2);
    expect(readFileSync(join(outDir, "diff.md"), "utf8")).toContain("lesson one");
  });

  it("consolidates a log directory in filename order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-propose-batch-"));
    writeLog(dir, "b.jsonl");
    writeLog(dir, "a.jsonl");
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const outDir = join(dir, "dream-out");

    const result = await proposeDream({ model: proposalModel, outDir, store, logDir: dir });
    // two files × two proposals each
    expect(result.proposals).toHaveLength(4);
  });
});

describe("renderProposalDiff", () => {
  it("shows old-vs-new for a supersede proposal", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-diff-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    store.append(migrateMemory({ id: "old1", content: "the old lesson", source: "s", createdAt: "t" }));

    const diff = renderProposalDiff(
      [proposal({ content: "the new lesson", supersedes: ["old1"] })],
      store,
    );
    expect(diff).toContain("the new lesson");
    expect(diff).toContain("the old lesson");
    expect(diff).toContain("old1");
  });
});

describe("applyDream", () => {
  it("snapshots, gates through the reviewer, and persists approved entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-apply-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const proposalDir = join(dir, "dream-out");
    writeProposalDir([proposal({ content: "lesson a" }), proposal({ content: "lesson b" })], proposalDir, store);

    const decisions = [true, false];
    const reviewer: DreamReviewer = async () => decisions.shift() ?? false;

    const result = await applyDream({ proposalDir, store, reviewer });

    expect(result.proposed).toBe(2);
    expect(result.approved).toBe(1);
    expect(result.rejected).toBe(1);
    expect(result.skippedAlreadyKnown).toBe(0);
    expect(store.memories).toHaveLength(1);
    expect(store.memories[0]!.content).toBe("lesson a");
    expect(store.memories[0]!.status).toBe("active");

    // Snapshot landed before the rewrite, next to the store.
    const versions = readdirSync(join(dirname(store.path), "versions"));
    expect(versions.length).toBe(1);
    expect(result.snapshotPath).toContain(versions[0]!);

    // Persisted.
    const reloaded = SemanticMemoryStore.load(join(dir, "memory.jsonl"));
    expect(reloaded.memories).toHaveLength(1);
  });

  it("skips exact duplicates before asking the reviewer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-apply-dup-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    store.append(migrateMemory({ id: "old", content: "lesson a", source: "s", createdAt: "t" }));
    const proposalDir = join(dir, "dream-out");
    writeProposalDir([proposal({ content: "lesson a" })], proposalDir, store);

    let reviewed = 0;
    const reviewer: DreamReviewer = async () => {
      reviewed++;
      return true;
    };

    const result = await applyDream({ proposalDir, store, reviewer });

    expect(result.skippedAlreadyKnown).toBe(1);
    expect(result.approved).toBe(0);
    expect(reviewed).toBe(0);
    expect(store.memories).toHaveLength(1);
  });

  it("marks a superseded entry superseded and links supersededBy", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-apply-supersede-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    store.append(migrateMemory({ id: "old1", content: "the old lesson", source: "s", createdAt: "t" }));
    const proposalDir = join(dir, "dream-out");
    writeProposalDir([proposal({ content: "the new lesson", supersedes: ["old1"] })], proposalDir, store);

    const reviewer: DreamReviewer = async () => true;
    const result = await applyDream({ proposalDir, store, reviewer });

    expect(result.approved).toBe(1);
    const old = store.memories.find((m) => m.id === "old1")!;
    expect(old.status).toBe("superseded");
    expect(old.supersededBy).toBe(result.applied[0]!.id);
    const fresh = store.memories.find((m) => m.id === result.applied[0]!.id)!;
    expect(fresh.supersedes).toEqual(["old1"]);
  });

  it("leaves the store unchanged when the proposal dir has no proposals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-dream-apply-empty-"));
    const store = SemanticMemoryStore.create(join(dir, "memory.jsonl"));
    const proposalDir = join(dir, "dream-out");
    writeProposalDir([], proposalDir, store);

    const reviewer: DreamReviewer = async () => true;
    const result = await applyDream({ proposalDir, store, reviewer });

    expect(result.proposed).toBe(0);
    expect(store.memories).toHaveLength(0);
    expect(existsSync(result.snapshotPath)).toBe(true);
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
