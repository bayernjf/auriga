import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodePdfString, extractShowOperators, normalizeLine } from "../src/tools/builtin/read-pdf.js";
import { readPdfTool } from "../src/tools/builtin/read-pdf.js";
import type { ToolContext } from "../src/types.js";

/**
 * Two fixtures, for two different things:
 *
 * - `sample-cups.pdf` is produced by macOS `cupsfilter`, i.e. a real writer:
 *   FlateDecode streams, subset fonts, whitespace padding for justification.
 *   If the extractor only worked on hand-built files, it would not work.
 * - `sample-plain.pdf` is hand-built and uncompressed so the escape and TJ-kern
 *   paths can be asserted exactly.
 */

const FIXTURE_CUPS = new URL("./fixtures/sample-cups.pdf", import.meta.url).pathname;
const FIXTURE_PLAIN = new URL("./fixtures/sample-plain.pdf", import.meta.url).pathname;
const FIXTURE_NOTEXT = new URL("./fixtures/sample-notext.pdf", import.meta.url).pathname;

let dir: string;
const ctx = (): ToolContext => ({ cwd: dir });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "auriga-pdf-"));
  await copyFile(FIXTURE_CUPS, join(dir, "real.pdf"));
  await copyFile(FIXTURE_PLAIN, join(dir, "plain.pdf"));
  await copyFile(FIXTURE_NOTEXT, join(dir, "notext.pdf"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function read(name: string, args: Record<string, unknown> = {}) {
  return readPdfTool.execute({ path: name, ...args }, ctx());
}

describe("pdf text helpers", () => {
  it("decodes escapes and octal character codes", () => {
    expect(decodePdfString("a\\(b\\)c")).toBe("a(b)c");
    expect(decodePdfString("\\101\\102")).toBe("AB");
    expect(decodePdfString("line\\nbreak")).toBe("line\nbreak");
  });

  it("keeps a parenthesis inside a string from ending it early", () => {
    const ops = extractShowOperators("BT (a (nested) tail) Tj ET");
    expect(ops).toEqual([{ text: "a (nested) tail" }]);
  });

  it("turns a large negative kern in TJ into a space", () => {
    const ops = extractShowOperators("BT [(Hello) -300 (World)] TJ ET");
    expect(ops[0]?.text).toBe("Hello World");
  });

  it("does not insert a space for a small kern", () => {
    const ops = extractShowOperators("BT [(Hel) -20 (lo)] TJ ET");
    expect(ops[0]?.text).toBe("Hello");
  });

  it("collapses justification padding", () => {
    expect(normalizeLine("Hello        world   ")).toBe("Hello world");
  });
});

describe("read_pdf — real writer output", () => {
  it("extracts the lines the document shows", async () => {
    const result = await read("real.pdf");
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as { pages: number; lineCount: number; text: string };
    expect(payload.pages).toBeGreaterThan(0);
    expect(payload.text).toContain("Hello from a real PDF writer.");
    expect(payload.text).toContain("Second line here.");
    expect(payload.lineCount).toBeGreaterThan(0);
  });
});

describe("read_pdf — escape and kern paths (uncompressed fixture)", () => {
  it("extracts each shown string, including escaped parens", async () => {
    const payload = JSON.parse((await read("plain.pdf")).output) as { pages: number; text: string; lineCount: number };
    expect(payload.pages).toBe(1);
    expect(payload.text).toContain("Hello (escaped) paren");
    expect(payload.text).toContain("Split Words");
    expect(payload.text).toContain("octal AB");
    expect(payload.lineCount).toBe(3);
  });

  it("caps lines but reports the true count", async () => {
    const payload = JSON.parse((await read("plain.pdf", { maxLines: 1 })).output) as {
      lineCount: number;
      truncated: boolean;
      text: string;
    };
    expect(payload.lineCount).toBe(3);
    expect(payload.truncated).toBe(true);
    expect(payload.text.split("\n")).toHaveLength(1);
  });
});

describe("read_pdf — a page with no text", () => {
  it("returns an empty result with a warning instead of failing", async () => {
    const payload = JSON.parse((await read("notext.pdf")).output) as {
      textLength: number;
      lineCount: number;
      warnings?: string[];
    };
    expect(payload.lineCount).toBe(0);
    expect(payload.textLength).toBe(0);
    expect(payload.warnings?.join(" ")).toContain("likely scans");
  });
});

describe("read_pdf — refusals", () => {
  it("refuses a file without a PDF header", async () => {
    await writeFile(join(dir, "fake.pdf"), "this is not a pdf", "utf8");
    const result = await read("fake.pdf");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("missing %PDF- header");
  });

  it("refuses an encrypted document instead of returning partial nonsense", async () => {
    const body = "%PDF-1.4\n1 0 obj << /Type /XRef /Encrypt 9 0 R >> endobj\n%%EOF\n";
    await writeFile(join(dir, "enc.pdf"), body, "utf8");
    const result = await read("enc.pdf");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("encrypted");
  });

  it("refuses a path outside the working directory", async () => {
    const result = await readPdfTool.execute({ path: "../escape.pdf" }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("outside cwd");
  });

  it("reports a missing file", async () => {
    const result = await read("missing.pdf");
    expect(result.ok).toBe(false);
  });
});
