import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { pptxParagraphs, slideIndex } from "../ooxml.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";
import { readZip } from "../zip.js";

/**
 * PPTX text reader — the presentation half of agent-world's `fileParse` node
 * (`packages/server/src/parse-file.ts:250-263`).
 *
 * Each slide is returned on its own rather than joined into one blob: the
 * source product glued slides together with "\n\n" and lost the page
 * boundaries, and a caller summarising a deck needs to know which slide a line
 * came from. The slide order is by number, not by filename — `slide10.xml`
 * sorts before `slide2.xml` as a string, which is how a deck silently loses its
 * order.
 *
 * Not carried over: images from `ppt/media/*` (no artifact channel — counted
 * instead), speaker notes (`ppt/notesSlides/*`), and the slide titles that
 * live outside `<a:p>` are still runs, so they do appear.
 */

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_SLIDES = 1_000;
const MAX_CHARS = 400_000;

interface PptxInput {
  path?: unknown;
  limit?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

export const readPptxTool: Tool = {
  name: "read_pptx",
  description:
    "Extract the text of each slide in a .pptx file inside the working directory, one entry per slide in slide order. Reports inline image count but does not return image bytes.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "PPTX path relative to the working directory." },
      limit: { type: "number", description: `Slide cap for output (default ${String(MAX_SLIDES)}).` },
    },
    required: ["path"],
  },
  dangerLevel: 0,
  outputContract: { requiredFields: ["slideCount", "slides"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as PptxInput;
    if (typeof args.path !== "string") return fail("path must be a string");
    if (!args.path.toLowerCase().endsWith(".pptx")) {
      return fail(`not a .pptx file: ${args.path} (.ppt is not supported)`);
    }

    const abs = resolveWithinCwd(ctx.cwd, args.path);
    if (!abs) return fail(`path outside cwd: ${args.path}`);
    const backend = backendForContext(ctx);

    const rawLimit = typeof args.limit === "number" ? args.limit : MAX_SLIDES;
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) return fail("limit must be a positive number");
    const limit = Math.min(Math.floor(rawLimit), MAX_SLIDES);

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
      return fail(`unreadable pptx: ${(e as Error).message}`);
    }

    const slideNames = [...entries.keys()].filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    if (slideNames.length === 0) return fail("pptx has no slide parts (ppt/slides/slideN.xml)");
    slideNames.sort((a, b) => slideIndex(a) - slideIndex(b));

    const slides: { index: number; lineCount: number; text: string }[] = [];
    let chars = 0;
    let truncated = false;
    for (const name of slideNames) {
      if (slides.length >= limit || chars > MAX_CHARS) {
        truncated = true;
        break;
      }
      const lines = pptxParagraphs((entries.get(name) as Buffer).toString("utf8")).filter(line => line !== "");
      const text = lines.join("\n");
      slides.push({ index: slideIndex(name), lineCount: lines.length, text });
      chars += text.length + 1;
    }

    let images = 0;
    for (const name of entries.keys()) {
      if (name.startsWith("ppt/media/")) images += 1;
    }

    const payload = {
      slideCount: slideNames.length,
      returnedSlides: slides.length,
      characterCount: chars,
      truncated,
      imagesNotReturned: images,
      slides,
    };
    return { ok: true, output: JSON.stringify(payload), truncated: false };
  },
};
