import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadStrategyFile, saveStrategyFile } from "../src/improvement/strategy-store.js";
import { strategyToJson, type ImprovementStrategy } from "../src/improvement/strategy.js";
import { VersionedStrategy } from "../src/improvement/versioned-strategy.js";

const temps: string[] = [];
function tempDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `auriga-strategy-store-${name}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const strategy: ImprovementStrategy = {
  name: "custom",
  directives: { tool_missing: { summary: "s", patch: "P" } },
};

describe("loadStrategyFile", () => {
  it("loads a legacy single-strategy file as version 1", () => {
    const dir = tempDir("load");
    const path = join(dir, "strategy.json");
    writeFileSync(path, strategyToJson(strategy), "utf8");
    const loaded = loadStrategyFile(path);
    expect(loaded.current().name).toBe("custom");
    expect(loaded.current().directives.tool_missing?.patch).toBe("P");
    expect(loaded.history()).toHaveLength(1);
  });

  it("loads a versioned strategy file with full history", () => {
    const dir = tempDir("versioned");
    const path = join(dir, "strategy.json");
    const vs = new VersionedStrategy(strategy);
    vs.apply({ name: "next", directives: {} });
    saveStrategyFile(path, vs);
    const loaded = loadStrategyFile(path);
    expect(loaded.current().name).toBe("next");
    expect(loaded.history()).toHaveLength(2);
  });

  it("throws when the file is missing", () => {
    expect(() => loadStrategyFile(join(tempDir("missing"), "nope.json"))).toThrow(/not found/);
  });

  it("throws when the file is malformed", () => {
    const dir = tempDir("bad");
    const path = join(dir, "strategy.json");
    writeFileSync(path, "{ not json", "utf8");
    expect(() => loadStrategyFile(path)).toThrow(/not valid JSON/);
  });
});

describe("saveStrategyFile", () => {
  it("round-trips the version history", () => {
    const dir = tempDir("save");
    const path = join(dir, "strategy.json");
    const vs = new VersionedStrategy(strategy);
    vs.apply({ name: "next", directives: {} }, "p-1");
    saveStrategyFile(path, vs);
    const loaded = loadStrategyFile(path);
    expect(loaded.history()).toHaveLength(2);
    expect(loaded.history()[1]).toMatchObject({ proposalId: "p-1", version: 2 });
  });
});
