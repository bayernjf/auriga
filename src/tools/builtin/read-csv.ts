import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";

/**
 * CSV reader — the auriga port of agent-world's `table` node, scoped to the
 * format that needs no parser dependency.
 *
 * The parse follows RFC 4180 rather than splitting on the delimiter, because
 * the naive split is wrong on exactly the inputs that matter: quoted fields
 * containing the delimiter, embedded newlines inside quotes, and doubled
 * quotes for a literal quote character. A "CSV reader" that cannot read those
 * is a reader that silently corrupts data.
 */

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 5_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

interface CsvInput {
  path?: unknown;
  delimiter?: unknown;
  hasHeader?: unknown;
  limit?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

interface ParsedCsv {
  records: string[][];
  /** True when the input ended inside an unterminated quoted field. */
  unterminatedQuote: boolean;
}

/** RFC 4180 state machine. Exported for tests; not part of the tool surface. */
export function parseCsv(text: string, delimiter: string): ParsedCsv {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldWasQuoted = false;
  let i = 0;

  const pushField = (): void => {
    record.push(field);
    field = "";
    fieldWasQuoted = false;
  };
  const pushRecord = (): void => {
    // Capture quotedness before pushField resets it: a line consisting of a
    // quoted empty field ("") is real data, while a bare empty line is not.
    const quoted = fieldWasQuoted;
    pushField();
    const isBlankLine = record.length === 1 && record[0] === "" && !quoted;
    if (!isBlankLine) records.push(record);
    record = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
      fieldWasQuoted = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      i += 1;
      continue;
    }
    if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRecord();
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushRecord();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }

  const endedWithContent = field !== "" || record.length > 0;
  if (endedWithContent) {
    if (inQuotes) {
      // Close the partial record so the caller can see the data and the warning.
      pushField();
      if (!(record.length === 1 && record[0] === "")) records.push(record);
      return { records, unterminatedQuote: true };
    }
    pushRecord();
  }
  return { records, unterminatedQuote: false };
}

export const readCsvTool: Tool = {
  name: "read_csv",
  description:
    "Read a CSV file inside the working directory and return headers plus rows as JSON. Handles quoted fields, embedded newlines and CRLF.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "CSV path relative to the working directory." },
      delimiter: { type: "string", description: "Field delimiter; defaults to a comma." },
      hasHeader: { type: "boolean", description: "Treat the first record as headers; defaults to true." },
      limit: { type: "number", description: "Row cap for output (default 100, max 5000)." },
    },
    required: ["path"],
  },
  dangerLevel: 0,
  outputContract: { requiredFields: ["rowCount", "rows"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as CsvInput;
    if (typeof args.path !== "string") return fail("path must be a string");

    const abs = resolveWithinCwd(ctx.cwd, args.path);
    if (!abs) return fail(`path outside cwd: ${args.path}`);
    const backend = backendForContext(ctx);

    const delimiter = typeof args.delimiter === "string" && args.delimiter !== "" ? args.delimiter : ",";
    if (delimiter.length !== 1) return fail("delimiter must be a single character");
    if (delimiter === '"' || delimiter === "\n" || delimiter === "\r") {
      return fail("delimiter must not be a quote or a line break");
    }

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

    let text: string;
    try {
      text = await backend.read(abs, { encoding: "utf8" });
    } catch (e) {
      return fail((e as Error).message);
    }
    // A UTF-8 BOM would otherwise become part of the first header name.
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

    const parsed = parseCsv(text, delimiter);
    const headers = hasHeader ? (parsed.records[0] ?? []) : [];
    const body = hasHeader ? parsed.records.slice(1) : parsed.records;

    const rows = body.slice(0, limit).map(record => {
      if (!hasHeader) return record;
      const row: Record<string, string> = {};
      for (let c = 0; c < headers.length; c++) {
        row[headers[c] ?? `column_${String(c)}`] = record[c] ?? "";
      }
      // Records longer than the header row keep their extra cells rather than
      // dropping them silently.
      for (let c = headers.length; c < record.length; c++) {
        row[`column_${String(c)}`] = record[c] ?? "";
      }
      return row;
    });

    const payload = {
      rowCount: body.length,
      truncated: body.length > limit,
      headers,
      ...(parsed.unterminatedQuote ? { warning: "unterminated quoted field at end of file" } : {}),
      rows,
    };
    return { ok: true, output: JSON.stringify(payload), truncated: false };
  },
};
