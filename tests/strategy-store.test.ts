import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadStrategyFile } from "../src/improvement/strategy-store.js";
import { strategyToJson, type ImprovementStrategy } from "../src/improvement/strategy.js";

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
  it("loads a valid strategy file", () => {
    const dir = tempDir("load");
    const path = join(dir, "strategy.json");
    writeFileSync(path, strategyToJson(strategy), "utf8");
    const loaded = loadStrategyFile(path);
    expect(loaded.name).toBe("custom");
    expect(loaded.directives.tool_missing?.patch).toBe("P");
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
