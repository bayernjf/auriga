import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { MAX_ZIP_ENTRIES, readZip } from "../src/tools/zip.js";

/**
 * The source product bounds Office unzipping in `safeUnzip`
 * (agent-world `packages/server/src/parse-file.ts:5-54`): archive size, entry
 * count, declared uncompressed total, then the real byte total. Without those
 * ceilings a small .xlsx upload is an unbounded allocation.
 *
 * Each guard is exercised by shrinking the limit instead of building a giant
 * fixture — the limits are injectable, so the real workbook stays real.
 */

const fixture = new URL("./fixtures/sample.xlsx", import.meta.url);

describe("zip decompression guards", () => {
  it("reads the real workbook under the default ceilings", async () => {
    const entries = readZip(await readFile(fixture));
    expect(entries.size).toBeGreaterThan(0);
  });

  it("refuses an archive with more entries than the limit allows", async () => {
    const buf = await readFile(fixture);
    expect(() => readZip(buf, { maxEntries: 2 })).toThrow(/entries, above the 2 limit/);
  });

  it("refuses an archive whose entries declare more bytes than the budget", async () => {
    const buf = await readFile(fixture);
    expect(() => readZip(buf, { maxTotalUncompressed: 100 })).toThrow(/possible decompression bomb/);
  });

  it("defaults to the same ceilings the source product used", () => {
    expect(MAX_ZIP_ENTRIES).toBe(20_000);
  });
});
