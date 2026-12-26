import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VersionedPipeline } from "../src/improvement/versioned-pipeline.js";
import { loadPipelineFile, savePipelineFile } from "../src/improvement/pipeline-store.js";

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-vpipeline-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("VersionedPipeline", () => {
  it("starts with the built-in flow and appends versions on apply/rollback", () => {
    const pipeline = new VersionedPipeline();
    expect(pipeline.current()).toBeUndefined();
    expect(pipeline.history()).toEqual([{ version: 1, appliedAt: new Date(0).toISOString() }]);
    expect(pipeline.apply("./flows/a.mjs", "p-1", new Date("2026-12-01T00:00:00Z"))).toBe(2);
    expect(pipeline.current()).toBe("./flows/a.mjs");
    expect(pipeline.apply("./flows/b.mjs", "p-2")).toBe(3);
    expect(pipeline.rollback(2, new Date("2026-12-02T00:00:00Z"))).toBe(4);
    expect(pipeline.current()).toBe("./flows/a.mjs");
    expect(pipeline.history()[3]).toMatchObject({ version: 4, modulePath: "./flows/a.mjs" });
  });

  it("rejects empty paths and unknown rollback versions", () => {
    const pipeline = new VersionedPipeline();
    expect(() => pipeline.apply("   ")).toThrow(/non-empty/);
    expect(() => pipeline.rollback(9)).toThrow(/unknown pipeline version/);
  });

  it("restores a persisted history", () => {
    const restored = VersionedPipeline.restore([
      { version: 1, appliedAt: "1970-01-01T00:00:00.000Z" },
      { version: 2, modulePath: "./x.mjs", proposalId: "p", appliedAt: "2026-12-01T00:00:00.000Z" },
    ]);
    expect(restored.current()).toBe("./x.mjs");
    expect(restored.history()).toHaveLength(2);
  });
});

describe("pipeline-store", () => {
  it("treats a missing file as the built-in flow and round-trips selection history", () => {
    const dir = makeDir();
    const file = join(dir, "nested", "pipeline.json");
    expect(loadPipelineFile(file).current()).toBeUndefined();
    const pipeline = new VersionedPipeline();
    pipeline.apply("./flows/a.mjs", "p-1", new Date("2026-12-01T00:00:00Z"));
    savePipelineFile(file, pipeline);
    const loaded = loadPipelineFile(file);
    expect(loaded.current()).toBe("./flows/a.mjs");
    expect(loaded.history()).toEqual(pipeline.history());
  });

  it("rejects malformed pipeline files", () => {
    const dir = makeDir();
    const badJson = join(dir, "bad.json");
    writeFileSync(badJson, "not json");
    expect(() => loadPipelineFile(badJson)).toThrow(/not valid JSON/);
    const empty = join(dir, "empty.json");
    writeFileSync(empty, JSON.stringify({ versions: [] }));
    expect(() => loadPipelineFile(empty)).toThrow(/non-empty array/);
  });
});
