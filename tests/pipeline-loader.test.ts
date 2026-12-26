import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImprovementPipeline, PipelineLoadError } from "../src/improvement/pipeline-loader.js";
import type { ImprovementPipeline } from "../src/improvement/pipeline.js";

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-pipeline-"));
  dirs.push(dir);
  return dir;
}
function writeModule(dir: string, name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("loadImprovementPipeline", () => {
  it("loads a default-export pipeline object", async () => {
    const path = writeModule(makeDir(), "p.mjs", 'export default { run: async () => "object-ok" };');
    const pipeline = await loadImprovementPipeline(path);
    expect(await pipeline.run({} as never)).toBe("object-ok");
  });

  it("loads a default-export factory returning a pipeline", async () => {
    const path = writeModule(makeDir(), "factory.mjs", 'export default () => ({ run: async () => "factory-ok" });');
    const pipeline = await loadImprovementPipeline(path);
    expect(await pipeline.run({} as never)).toBe("factory-ok");
  });

  it("loads named pipeline and createPipeline exports", async () => {
    const dir = makeDir();
    const named = writeModule(dir, "named.mjs", 'export const pipeline = { run: async () => "named-ok" };');
    expect(await (await loadImprovementPipeline(named)).run({} as never)).toBe("named-ok");
    const created = writeModule(dir, "created.mjs", 'export const createPipeline = async () => ({ run: async () => "created-ok" });');
    expect(await (await loadImprovementPipeline(created)).run({} as never)).toBe("created-ok");
  });

  it("resolves relative paths against cwd", async () => {
    const dir = makeDir();
    writeModule(dir, "rel.mjs", 'export default { run: async () => "rel-ok" };');
    const pipeline: ImprovementPipeline = await loadImprovementPipeline("./rel.mjs", dir);
    expect(await pipeline.run({} as never)).toBe("rel-ok");
  });

  it("rejects missing files, invalid shapes and failing factories with PipelineLoadError", async () => {
    const dir = makeDir();
    await expect(loadImprovementPipeline(join(dir, "missing.mjs"))).rejects.toBeInstanceOf(PipelineLoadError);
    const bad = writeModule(dir, "bad.mjs", 'export default { notRun: true };');
    await expect(loadImprovementPipeline(bad)).rejects.toThrow(/must export a pipeline object/);
    const empty = writeModule(dir, "empty.mjs", "export const something = 1;");
    await expect(loadImprovementPipeline(empty)).rejects.toThrow(/must export a pipeline object/);
    const throwing = writeModule(dir, "throw.mjs", 'export default () => { throw new Error("boom"); };');
    await expect(loadImprovementPipeline(throwing)).rejects.toThrow(/factory in .* failed: boom/);
    const syntax = writeModule(dir, "syntax.mjs", "export default {");
    await expect(loadImprovementPipeline(syntax)).rejects.toThrow(/cannot import pipeline/);
  });
});
