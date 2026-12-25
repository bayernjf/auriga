import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";
import { readZip } from "../zip.js";

/**
 * XLSX reader — the auriga port of agent-world's `table` node for the Excel
 * case, without pulling in an office-file library.
 *
 * An `.xlsx` is a ZIP of XML parts, so this reuses the in-repo ZIP reader and
 * parses the handful of parts that matter: the workbook (for sheet names), its
 * relationships (name → part path), the shared string table, and the sheet
 * itself.
 *
 * What it does NOT do, so a caller cannot be surprised:
 *
 * - No formula evaluation. A formula cell reports Excel's cached value, which
 *   is what the file already stores. Recomputing would be a spreadsheet engine.
 * - Dates stay as Excel serial numbers. Distinguishing a date from a number
 *   needs the styles part and a format-code table; a "2024-03-01" that is
 *   actually a serial would be a silent lie, so the raw number is reported.
 * - No `.xls` (the older binary format), no merged-cell expansion, no images.
 */

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 2_000;
const MAX_CELLS = 200_000;

interface XlsxInput {
  path?: unknown;
  sheet?: unknown;
  hasHeader?: unknown;
  limit?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Decode the XML entities that can appear in cell text and attribute values. */
export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
    if (body.startsWith("#x")) return String.fromCodePoint(parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(parseInt(body.slice(1), 10));
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/** Read one attribute out of a single tag string. */
export function attr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  const m = re.exec(tag);
  return m ? decodeXmlEntities(m[1] ?? "") : undefined;
}

/** "A" → 1, "AA" → 27. Empty/garbage → 0. */
export function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref);
  if (!letters) return 0;
  let n = 0;
  for (const ch of letters[0]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

interface SheetRef {
  name: string;
  path: string;
}

function resolveSheets(entries: Map<string, Buffer>): SheetRef[] {
  const workbook = entries.get("xl/workbook.xml");
  if (!workbook) throw new Error("xlsx is missing xl/workbook.xml");
  const rels = entries.get("xl/_rels/workbook.xml.rels");

  const relTargets = new Map<string, string>();
  if (rels) {
    const relXml = rels.toString("utf8");
    for (const m of relXml.matchAll(/<Relationship\b[^>]*>/g)) {
      const tag = m[0];
      const id = attr(tag, "Id");
      const target = attr(tag, "Target");
      if (!id || !target) continue;
      // Targets are usually relative to xl/, sometimes written with a leading
      // slash. Normalize both into a full part name.
      const normalized = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
      relTargets.set(id, normalized.replace(/\\/g, "/"));
    }
  }

  const sheets: SheetRef[] = [];
  const sheetXml = workbook.toString("utf8");
  for (const m of sheetXml.matchAll(/<sheet\b[^>]*>/g)) {
    const tag = m[0];
    const name = attr(tag, "name") ?? `sheet${String(sheets.length + 1)}`;
    const relId = attr(tag, "r:id");
    const path = (relId ? relTargets.get(relId) : undefined) ?? `xl/worksheets/sheet${String(sheets.length + 1)}.xml`;
    sheets.push({ name, path });
  }
  if (sheets.length === 0) throw new Error("xlsx workbook declares no sheets");
  return sheets;
}

function parseSharedStrings(entries: Map<string, Buffer>): string[] {
  const part = entries.get("xl/sharedStrings.xml");
  if (!part) return [];
  const xml = part.toString("utf8");
  const out: string[] = [];
  // Each <si> holds one string; rich text splits it across several <t> runs
  // that concatenate into a single value.
  for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const inner = m[1] ?? "";
    let text = "";
    let found = false;
    for (const t of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      text += decodeXmlEntities(t[1] ?? "");
      found = true;
    }
    // A phonetic hint (<rPh>) also uses <t>; drop it rather than mangle the value.
    out.push(found ? text : "");
  }
  return out;
}

interface Cell {
  col: number;
  value: string | number | boolean;
}

function cellValue(tag: string, body: string, shared: string[]): string | number | boolean {
  const type = attr(tag, "t");
  const rawV = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
  const v = rawV === undefined ? undefined : decodeXmlEntities(rawV);

  if (type === "inlineStr") {
    let text = "";
    for (const t of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) text += decodeXmlEntities(t[1] ?? "");
    return text;
  }
  if (type === "s") {
    const idx = v === undefined ? -1 : Number(v);
    return Number.isInteger(idx) && idx >= 0 ? (shared[idx] ?? "") : "";
  }
  if (type === "str") return v ?? "";
  if (type === "b") return v === "1";
  if (type === "e") return v ?? "";
  if (v === undefined) return "";
  const num = Number(v);
  return Number.isFinite(num) ? num : v;
}

interface SheetRows {
  rows: Array<{ row: number; cells: Cell[] }>;
  cellCount: number;
}

function parseSheet(entries: Map<string, Buffer>, path: string, shared: string[]): SheetRows {
  const part = entries.get(path);
  if (!part) throw new Error(`xlsx is missing the sheet part ${path}`);
  const xml = part.toString("utf8");

  const rows: Array<{ row: number; cells: Cell[] }> = [];
  let cellCount = 0;
  for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const r = Number(attr(`<row${rowMatch[1] ?? ""}>`, "r"));
    const body = rowMatch[2] ?? "";
    const cells: Cell[] = [];
    for (const cellMatch of body.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
      const tag = `<c${cellMatch[1] ?? cellMatch[3] ?? ""}>`;
      const ref = attr(tag, "r") ?? "";
      const col = columnIndex(ref);
      if (col === 0) continue;
      cells.push({ col, value: cellValue(tag, cellMatch[2] ?? "", shared) });
      cellCount += 1;
      if (cellCount > MAX_CELLS) throw new Error(`sheet exceeds ${String(MAX_CELLS)} cells`);
    }
    rows.push({ row: Number.isFinite(r) && r > 0 ? r : rows.length + 1, cells });
  }
  return { rows, cellCount };
}

/** Turn sparse cells into dense values, sized by the widest row. */
function densify(rows: Array<{ row: number; cells: Cell[] }>, width: number): Array<Array<string | number | boolean>> {
  return rows.map(({ cells }) => {
    const out: Array<string | number | boolean> = new Array<string | number | boolean>(width).fill("");
    for (const { col, value } of cells) {
      if (col <= width) out[col - 1] = value;
    }
    return out;
  });
}

export const readXlsxTool: Tool = {
  name: "read_xlsx",
  description:
    "Read one sheet of an .xlsx file inside the working directory and return headers plus rows as JSON. Reports cached formula values and raw date serials; it does not evaluate formulas.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "XLSX path relative to the working directory." },
      sheet: { type: "string", description: "Sheet name or 1-based index; defaults to the first sheet." },
      hasHeader: { type: "boolean", description: "Treat the first row as headers; defaults to true." },
      limit: { type: "number", description: "Row cap for output (default 100, max 2000)." },
    },
    required: ["path"],
  },
  dangerLevel: 0,
  outputContract: { requiredFields: ["rowCount", "rows"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as XlsxInput;
    if (typeof args.path !== "string") return fail("path must be a string");

    const abs = resolveWithinCwd(ctx.cwd, args.path);
    if (!abs) return fail(`path outside cwd: ${args.path}`);
    const backend = backendForContext(ctx);

    const hasHeader = args.hasHeader === undefined ? true : args.hasHeader;
    if (typeof hasHeader !== "boolean") return fail("hasHeader must be a boolean");

    const rawLimit = typeof args.limit === "number" ? args.limit : DEFAULT_LIMIT;
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) return fail("limit must be a positive number");
    const limit = Math.min(Math.floor(rawLimit), MAX_LIMIT);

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
      return fail(`unreadable xlsx: ${(e as Error).message}`);
    }

    try {
      const sheets = resolveSheets(entries);
      let chosen = sheets[0];
      if (typeof args.sheet === "string" && args.sheet !== "") {
        const byName = sheets.find(s => s.name === args.sheet);
        const asIndex = Number(args.sheet);
        const byIndex = Number.isInteger(asIndex) && asIndex >= 1 ? sheets[asIndex - 1] : undefined;
        const match = byName ?? byIndex;
        if (!match) return fail(`no sheet named or numbered "${args.sheet}" (have: ${sheets.map(s => s.name).join(", ")})`);
        chosen = match;
      }
      if (!chosen) return fail("workbook declares no usable sheet");

      const shared = parseSharedStrings(entries);
      const parsed = parseSheet(entries, chosen.path, shared);

      const width = parsed.rows.reduce((max, r) => Math.max(max, ...r.cells.map(c => c.col)), 0);
      const dense = densify(parsed.rows, width);
      const headers = hasHeader ? (dense[0] ?? []).map(v => String(v)) : [];
      const body = hasHeader ? dense.slice(1) : dense;

      const rows = body.slice(0, limit).map(record => {
        if (!hasHeader) return record;
        const row: Record<string, string | number | boolean> = {};
        for (let c = 0; c < width; c++) {
          const key = headers[c] !== undefined && headers[c] !== "" ? (headers[c] as string) : `column_${String(c)}`;
          row[key] = record[c] ?? "";
        }
        return row;
      });

      const payload = {
        sheet: chosen.name,
        sheets: sheets.map(s => s.name),
        rowCount: body.length,
        truncated: body.length > limit,
        headers,
        rows,
      };
      return { ok: true, output: JSON.stringify(payload), truncated: false };
    } catch (e) {
      return fail((e as Error).message);
    }
  },
};
