import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDocxTool } from "../src/tools/builtin/read-docx.js";
import { readPptxTool } from "../src/tools/builtin/read-pptx.js";
import type { ToolContext } from "../src/types.js";
import { zipStored } from "./fixtures/zip-writer.js";

/**
 * Behaves like agent-world's `fileParse` node on DOCX/PPTX
 * (`packages/server/src/parse-file.ts:243-263`), which the first migration
 * round missed: `read_pdf` had been ported, so the two Office formats went
 * unnoticed even though the source product handled them.
 */

let dir = "";
let ctx: ToolContext;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "auriga-docx-"));
  ctx = { cwd: dir };
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function docx(paragraphs: string[], extra: Record<string, string | Buffer> = {}): Buffer {
  const body = paragraphs.map(p => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("");
  return zipStored({
    "[Content_Types].xml": '<Types/>',
    "word/document.xml":
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    ...extra,
  });
}

function pptx(slides: { name: string; lines: string[] }[]): Buffer {
  const files: Record<string, string | Buffer> = { "[Content_Types].xml": "<Types/>" };
  for (const slide of slides) {
    const paras = slide.lines.map(l => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join("");
    files[`ppt/slides/${slide.name}`] = `<p:sld><p:cSld><p:spTree>${paras}</p:spTree></p:cSld></p:sld>`;
  }
  return zipStored(files);
}

describe("read_docx", () => {
  it("extracts one line per paragraph and decodes entities", async () => {
    await writeFile(join(dir, "a.docx"), docx(["Hello from Word", "Second line with &amp; entity"]));
    const result = await readDocxTool.execute({ path: "a.docx" }, ctx);
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as { paragraphCount: number; text: string };
    expect(payload.paragraphCount).toBe(2);
    expect(payload.text.split("\n")).toEqual(["Hello from Word", "Second line with & entity"]);
  });

  it("reports media it did not return instead of dropping them silently", async () => {
    await writeFile(join(dir, "b.docx"), docx(["text"], { "word/media/image1.png": Buffer.from("png") }));
    const result = await readDocxTool.execute({ path: "b.docx" }, ctx);
    expect((JSON.parse(result.output) as { imagesNotReturned: number }).imagesNotReturned).toBe(1);
  });

  it("turns a tab element into a space instead of gluing the runs", async () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      "<w:p><w:r><w:t>left</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>right</w:t></w:r></w:p>" +
      "</w:body></w:document>";
    await writeFile(join(dir, "c.docx"), zipStored({ "word/document.xml": xml }));
    const result = await readDocxTool.execute({ path: "c.docx" }, ctx);
    expect((JSON.parse(result.output) as { text: string }).text).toBe("left right");
  });

  it("fails clearly when word/document.xml is missing", async () => {
    await writeFile(join(dir, "d.docx"), zipStored({ "[Content_Types].xml": "<Types/>" }));
    const result = await readDocxTool.execute({ path: "d.docx" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("word/document.xml");
  });

  it("refuses the legacy .doc format rather than mis-reading it", async () => {
    await writeFile(join(dir, "legacy.doc"), Buffer.from("not a zip"));
    const result = await readDocxTool.execute({ path: "legacy.doc" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(".doc is not supported");
  });

  it("refuses a path outside the working directory", async () => {
    const result = await readDocxTool.execute({ path: "../../etc/passwd.docx" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("outside cwd");
  });
});

describe("read_pptx", () => {
  it("returns each slide in number order, not filename order", async () => {
    await writeFile(
      join(dir, "deck.pptx"),
      pptx([
        { name: "slide10.xml", lines: ["Ten"] },
        { name: "slide2.xml", lines: ["Two Title", "Two body"] },
        { name: "slide1.xml", lines: ["One"] },
      ]),
    );
    const result = await readPptxTool.execute({ path: "deck.pptx" }, ctx);
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as { slideCount: number; slides: { index: number; text: string }[] };
    expect(payload.slideCount).toBe(3);
    expect(payload.slides.map(s => s.index)).toEqual([1, 2, 10]);
    expect(payload.slides[1]?.text).toBe("Two Title\nTwo body");
  });

  it("falls back to bare text runs when a slide has no paragraph element", async () => {
    await writeFile(join(dir, "bare.pptx"), zipStored({ "ppt/slides/slide1.xml": "<p:sld><a:t>lonely run</a:t></p:sld>" }));
    const result = await readPptxTool.execute({ path: "bare.pptx" }, ctx);
    const payload = JSON.parse(result.output) as { slides: { text: string }[] };
    expect(payload.slides[0]?.text).toBe("lonely run");
  });

  it("fails clearly when the deck has no slide parts", async () => {
    await writeFile(join(dir, "empty.pptx"), zipStored({ "[Content_Types].xml": "<Types/>" }));
    const result = await readPptxTool.execute({ path: "empty.pptx" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("no slide parts");
  });

  it("respects the slide limit and says it truncated", async () => {
    await writeFile(
      join(dir, "many.pptx"),
      pptx([
        { name: "slide1.xml", lines: ["a"] },
        { name: "slide2.xml", lines: ["b"] },
        { name: "slide3.xml", lines: ["c"] },
      ]),
    );
    const result = await readPptxTool.execute({ path: "many.pptx", limit: 2 }, ctx);
    const payload = JSON.parse(result.output) as { returnedSlides: number; truncated: boolean };
    expect(payload.returnedSlides).toBe(2);
    expect(payload.truncated).toBe(true);
  });
});
