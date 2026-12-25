import { inflateSync } from "node:zlib";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";

/**
 * PDF text extractor — the auriga port of agent-world's `fileParse` node for
 * the PDF case, without adding a PDF library.
 *
 * What it actually does: find content streams, inflate the FlateDecode ones,
 * and pull the strings out of `Tj` / `TJ` text-showing operators.
 *
 * What it cannot do, stated up front because a text extractor that quietly
 * returns garbage is worse than one that refuses:
 *
 * - **Scanned pages produce nothing.** There is no OCR here (that is G4's
 *   `ocr`, judged no-migrate), so an image-only page yields zero characters.
 * - **CID / Identity-H fonts produce byte soup.** Those map bytes to glyphs via
 *   a CMap rather than ASCII; without decoding the CMap the bytes are not
 *   letters. The tool flags this in `warnings` instead of pretending.
 * - **Layout is flattened.** Columns and tables come out in content-stream
 *   order, not reading order.
 * - Encrypted files are refused outright; there is nothing to decrypt with.
 *
 * A general PDF library is the correct answer for anything beyond "get the text
 * out of a simple document". This is the zero-dependency version of that.
 */

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 400_000;
const DEFAULT_MAX_LINES = 500;
const MAX_MAX_LINES = 5_000;

interface PdfInput {
  path?: unknown;
  maxLines?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

/** Decode a PDF literal string body: backslash escapes and octal, no nesting. */
export function decodePdfString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    switch (next) {
      case "n":
        out += "\n";
        i += 1;
        break;
      case "r":
        out += "\r";
        i += 1;
        break;
      case "t":
        out += "\t";
        i += 1;
        break;
      case "b":
        out += "\b";
        i += 1;
        break;
      case "f":
        out += "\f";
        i += 1;
        break;
      case "(":
      case ")":
      case "\\":
        out += next;
        i += 1;
        break;
      case "\n":
      case "\r":
        // Line continuation inside a literal string.
        i += 1;
        break;
      default: {
        if (/[0-7]/.test(next)) {
          // Up to three octal digits form one character code.
          let digits = next;
          let k = i + 2;
          while (digits.length < 3 && k < raw.length && /[0-7]/.test(raw[k] as string)) {
            digits += raw[k] as string;
            k += 1;
          }
          out += String.fromCharCode(parseInt(digits, 8));
          i = k - 1;
          break;
        }
        out += next;
        i += 1;
      }
    }
  }
  return out;
}

interface ShowOperator {
  text: string;
}

/**
 * Extract text-showing operators from one content stream.
 *
 * A scanner rather than a parser: it walks the bytes tracking string literals
 * so a `)` inside a string does not end it early — the failure mode that makes
 * naive regex extraction cut sentences in half.
 */
export function extractShowOperators(content: string): ShowOperator[] {
  const out: ShowOperator[] = [];
  let i = 0;
  let pendingString = "";
  let inTextObject = false;
  let bracketDepth = 0;

  while (i < content.length) {
    const ch = content[i] as string;

    if (ch === "[") {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      i += 1;
      continue;
    }

    // Inside a TJ array, a large negative kern is the writer's way of putting a
    // space between two strings; without it "Hello" and "World" concatenate.
    if (bracketDepth > 0 && (ch === "-" || /[0-9]/.test(ch))) {
      const numMatch = /^-?\d+(?:\.\d+)?/.exec(content.slice(i));
      if (numMatch) {
        const value = Number(numMatch[0]);
        if (Number.isFinite(value) && value <= -100) pendingString += " ";
        i += numMatch[0].length;
        continue;
      }
    }

    if (ch === "(") {
      // Literal string: track nesting depth and escapes.
      let depth = 1;
      let j = i + 1;
      let raw = "";
      while (j < content.length && depth > 0) {
        const c = content[j] as string;
        if (c === "\\") {
          raw += c;
          raw += content[j + 1] ?? "";
          j += 2;
          continue;
        }
        if (c === "(") depth += 1;
        if (c === ")") {
          depth -= 1;
          if (depth === 0) break;
        }
        raw += c;
        j += 1;
      }
      pendingString += decodePdfString(raw);
      i = j + 1;
      continue;
    }

    if (ch === "B" && content.startsWith("BT", i)) {
      inTextObject = true;
      pendingString = "";
      i += 2;
      continue;
    }
    if (ch === "E" && content.startsWith("ET", i)) {
      if (pendingString !== "") out.push({ text: pendingString });
      inTextObject = false;
      pendingString = "";
      i += 2;
      continue;
    }
    if (ch === "T" && (content.startsWith("Tj", i) || content.startsWith("TJ", i))) {
      const op = content.startsWith("TJ", i) ? "TJ" : "Tj";
      if (pendingString !== "") out.push({ text: pendingString });
      pendingString = "";
      i += op.length;
      continue;
    }

    i += 1;
  }

  // A string shown without a following operator (malformed but common): keep it.
  if (inTextObject && pendingString !== "") out.push({ text: pendingString });

  return out;
}

/** Collapse the whitespace padding PDF writers use to justify a line. */
export function normalizeLine(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[ \t]+/g, " ").trim();
}

interface ParsedPdf {
  pages: number;
  lines: string[];
  warnings: string[];
  encrypted: boolean;
}

export function parsePdf(buffer: Buffer): ParsedPdf {
  const latin = buffer.toString("latin1");
  const warnings: string[] = [];

  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(latin)) {
    return { pages: 0, lines: [], warnings: ["document is encrypted"], encrypted: true };
  }

  // Page count: `/Type /Page` with no trailing "s" (the /Pages tree node).
  const pageMatches = latin.match(/\/Type\s*\/Page(?![s])/g);
  const pages = pageMatches ? pageMatches.length : 0;

  if (/\/Subtype\s*\/Type0/.test(latin) || /Identity-H/.test(latin)) {
    warnings.push("document uses a CID font; extracted text may be unreadable without a CMap");
  }

  const lines: string[] = [];
  const streamRe = /stream\r?\n/g;

  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(latin)) !== null) {
    const start = m.index + m[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;

    // The stream dictionary precedes "stream"; look back a bounded window for it.
    const dictStart = Math.max(0, m.index - 2_000);
    const dict = latin.slice(dictStart, m.index);

    let body = buffer.subarray(start, end);
    if (/\/Filter\s*\/FlateDecode/.test(dict) || /\/Filter\s*\[\s*\/FlateDecode/.test(dict)) {
      try {
        body = inflateSync(body);
      } catch {
        // Not every stream that declares FlateDecode decodes cleanly; skip it
        // rather than aborting the whole document.
        continue;
      }
    }

    const content = body.toString("latin1");
    if (!/BT/.test(content) || !/(Tj|TJ)/.test(content)) {
      streamRe.lastIndex = end;
      continue;
    }

    for (const show of extractShowOperators(content)) {
      const line = normalizeLine(show.text);
      if (line !== "") lines.push(line);
    }
    streamRe.lastIndex = end;
  }

  return { pages, lines, warnings, encrypted: false };
}

export const readPdfTool: Tool = {
  name: "read_pdf",
  description:
    "Extract text from a PDF file inside the working directory. Handles FlateDecode content streams; refuses encrypted files and reports when a CID font makes the text unreliable.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "PDF path relative to the working directory." },
      maxLines: { type: "number", description: "Output line cap (default 500, max 5000)." },
    },
    required: ["path"],
  },
  dangerLevel: 0,
  outputContract: { requiredFields: ["textLength", "lineCount"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as PdfInput;
    if (typeof args.path !== "string") return fail("path must be a string");

    const abs = resolveWithinCwd(ctx.cwd, args.path);
    if (!abs) return fail(`path outside cwd: ${args.path}`);
    const backend = backendForContext(ctx);

    const rawMax = typeof args.maxLines === "number" ? args.maxLines : DEFAULT_MAX_LINES;
    if (!Number.isFinite(rawMax) || rawMax <= 0) return fail("maxLines must be a positive number");
    const maxLines = Math.min(Math.floor(rawMax), MAX_MAX_LINES);

    try {
      const info = await backend.stat(abs);
      if (!info.isFile()) return fail(`not a file: ${args.path}`);
      if (info.size > MAX_FILE_BYTES) {
        return fail(`file too large: ${String(info.size)} bytes (max ${String(MAX_FILE_BYTES)})`);
      }
    } catch (e) {
      return fail((e as Error).message);
    }

    let buffer: Buffer;
    try {
      buffer = await backend.read(abs, { encoding: "buffer" });
    } catch (e) {
      return fail((e as Error).message);
    }

    if (buffer.subarray(0, 1024).toString("latin1").indexOf("%PDF-") < 0) {
      return fail("not a PDF: missing %PDF- header");
    }

    let parsed: ParsedPdf;
    try {
      parsed = parsePdf(buffer);
    } catch (e) {
      return fail(`unreadable pdf: ${(e as Error).message}`);
    }

    if (parsed.encrypted) return fail("pdf is encrypted; text cannot be extracted without a password");

    const text = parsed.lines.join("\n");
    const warnings = [...parsed.warnings];
    if (parsed.lines.length === 0) {
      warnings.push("no text found; the pages are likely scans (no OCR here)");
    }
    if (text.length > MAX_OUTPUT_CHARS) {
      warnings.push("text output truncated at the character cap");
    }

    const kept = parsed.lines.slice(0, maxLines);
    const payload = {
      pages: parsed.pages,
      lineCount: parsed.lines.length,
      textLength: Math.min(text.length, MAX_OUTPUT_CHARS),
      truncated: parsed.lines.length > maxLines || text.length > MAX_OUTPUT_CHARS,
      ...(warnings.length > 0 ? { warnings } : {}),
      text: kept.join("\n").slice(0, MAX_OUTPUT_CHARS),
    };
    return { ok: true, output: JSON.stringify(payload), truncated: false };
  },
};
