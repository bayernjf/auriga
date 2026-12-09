import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCsv, readCsvTool } from "../src/tools/builtin/read-csv.js";
import type { ToolContext } from "../src/types.js";

let dir: string;
const ctx = (): ToolContext => ({ cwd: dir });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "auriga-csv-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(content: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  await writeFile(join(dir, "data.csv"), content, "utf8");
  const result = await readCsvTool.execute({ path: "data.csv", ...args }, ctx());
  expect(result.ok).toBe(true);
  return JSON.parse(result.output) as Record<string, unknown>;
}

describe("parseCsv — RFC 4180", () => {
  it("splits plain records on the delimiter", () => {
    expect(parseCsv("a,b\n1,2", ",").records).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps a delimiter inside quotes", () => {
    expect(parseCsv('"x,y",z', ",").records).toEqual([["x,y", "z"]]);
  });

  it("unescapes doubled quotes", () => {
    expect(parseCsv('"he said ""hi""",1', ",").records).toEqual([['he said "hi"', "1"]]);
  });

  it("keeps a newline inside quotes", () => {
    expect(parseCsv('"multi\nline",2', ",").records).toEqual([["multi\nline", "2"]]);
  });

  it("handles CRLF without leaving a stray carriage return", () => {
    expect(parseCsv("a,b\r\n1,2\r\n", ",").records).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("drops blank lines but keeps a quoted empty field", () => {
    expect(parseCsv('a\n\n""\nb', ",").records).toEqual([["a"], [""], ["b"]]);
  });

  it("flags an unterminated quote instead of throwing", () => {
    const parsed = parseCsv('a,b\n"open,2', ",");
    expect(parsed.unterminatedQuote).toBe(true);
    expect(parsed.records[0]).toEqual(["a", "b"]);
  });
});

describe("read_csv tool", () => {
  it("zips headers with row values and reports the full row count", async () => {
    const out = await run("name,score\nada,9\nbob,7\n");
    expect(out["headers"]).toEqual(["name", "score"]);
    expect(out["rowCount"]).toBe(2);
    expect(out["rows"]).toEqual([
      { name: "ada", score: "9" },
      { name: "bob", score: "7" },
    ]);
  });

  it("caps output rows while still reporting how many exist", async () => {
    const out = await run("a\n1\n2\n3\n4\n", { limit: 2 });
    expect(out["rowCount"]).toBe(4);
    expect(out["truncated"]).toBe(true);
    expect(out["rows"]).toHaveLength(2);
  });

  it("returns positional rows when hasHeader is false", async () => {
    const out = await run("1,2\n3,4\n", { hasHeader: false });
    expect(out["headers"]).toEqual([]);
    expect(out["rows"]).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("strips a UTF-8 BOM so the first header stays clean", async () => {
    const out = await run("\ufeffname,score\nada,9\n");
    expect(out["headers"]).toEqual(["name", "score"]);
  });

  it("supports a non-comma delimiter", async () => {
    const out = await run("a;b\n1;2\n", { delimiter: ";" });
    expect(out["rows"]).toEqual([{ a: "1", b: "2" }]);
  });

  it("keeps cells that overflow the header row", async () => {
    const out = await run("a,b\n1,2,3\n");
    expect(out["rows"]).toEqual([{ a: "1", b: "2", column_2: "3" }]);
  });

  it("refuses a path outside the working directory", async () => {
    const result = await readCsvTool.execute({ path: "../escape.csv" }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("outside cwd");
  });

  it("refuses a multi-character delimiter", async () => {
    await writeFile(join(dir, "data.csv"), "a,b\n", "utf8");
    const result = await readCsvTool.execute({ path: "data.csv", delimiter: "||" }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("single character");
  });
});
