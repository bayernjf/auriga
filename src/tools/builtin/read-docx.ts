import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { docxParagraphs } from "../ooxml.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";
import { readZip } from "../zip.js";

/**
 * DOCX text reader — the document half of agent-world's `fileParse` node
 * (`packages/server/src/parse-file.ts:243-248`), which the first migration
 * round left out because `read_pdf` had already been ported.
 *
 * Scope, stated so a caller cannot be surprised:
 *
 * - Text only. The source product also exported `word/media/*` as image
 *   artifacts; auriga has no artifact channel (a tool result is a string), so
 *   inline images are reported by count rather than handed back — claiming
 *   otherwise would be a silent difference.
 * - No tables-as-grid, no styles, no comments, no tracked changes. The text of
 *   a table cell is a `w:t` run like any other, so it does appear, in reading
 *   order, without its cell boundaries.
 * - `.doc` (the older binary format) is refused rather than parsed as a ZIP.
 */

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PARAGRAPHS = 5_000;
const MAX_CHARS = 400_000;

interface DocxInput {
  path?: unknown;
  limit?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

export const readDocxTool: Tool = {
  name: "read_docx",
  description:
    "Extract the visible text of a .docx file inside the working directory, one line per paragraph. Reports inline image count but does not return image bytes.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "DOCX path relative to the working directory." },
      limit: { type: "number", description: `Paragraph cap for output (default ${String(MAX_PARAGRAPHS)}).` },
    },
    required: ["path"],
  },
  dangerLevel: 0,
  outputContract: { requiredFields: ["paragraphCount", "text"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as DocxInput;
    if (typeof args.path !== "string") return fail("path must be a string");
    if (!args.path.toLowerCase().endsWith(".docx")) {
      return fail(`not a .docx file: ${args.path} (.doc is not supported)`);
    }

    const abs = resolveWithinCwd(ctx.cwd, args.path);
    if (!abs) return fail(`path outside cwd: ${args.path}`);
    const backend = backendForContext(ctx);

    const rawLimit = typeof args.limit === "number" ? args.limit : MAX_PARAGRAPHS;
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) return fail("limit must be a positive number");
    const limit = Math.min(Math.floor(rawLimit), MAX_PARAGRAPHS);

    try {
      const info = await backend.stat(abs);
      if (!info.isFile()) return fail(`not a file: ${args.path}`);
      if (info.size > MAX_FILE_BYTES) {
        return fail(`file too large: ${String(info.size)} bytes (max ${String(MAX_FILE_BYTES)})`);
      }
    } catch (e) {
      return fail((e as Error).message);
    }

    let entries: Map<string, Buffer>;
    try {
      entries = readZip(await backend.read(abs, { encoding: "buffer" }));
    } catch (e) {
      return fail(`unreadable docx: ${(e as Error).message}`);
    }

    const document = entries.get("word/document.xml");
    if (!document) return fail("docx is missing word/document.xml");

    const all = docxParagraphs(document.toString("utf8"));
    // Trailing blank paragraphs are how Word pads a document, not content.
    while (all.length > 0 && all[all.length - 1] === "") all.pop();

    const kept: string[] = [];
    let chars = 0;
    let truncated = false;
    for (const paragraph of all) {
      if (kept.length >= limit || chars + paragraph.length > MAX_CHARS) {
        truncated = true;
        break;
      }
      kept.push(paragraph);
      chars += paragraph.length + 1;
    }

    let images = 0;
    for (const name of entries.keys()) {
      if (name.startsWith("word/media/")) images += 1;
    }

    const payload = {
      paragraphCount: all.length,
      returnedParagraphs: kept.length,
      characterCount: chars,
      truncated,
      imagesNotReturned: images,
      text: kept.join("\n"),
    };
    return { ok: true, output: JSON.stringify(payload), truncated: false };
  },
};
