import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncCtor } from "node:sqlite";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";

/**
 * Read-only SQLite query tool — the auriga port of agent-world's `database`
 * node, restricted to what a local agent actually needs: look at a database
 * file that is already on disk.
 *
 * Defense is layered on purpose:
 *
 * 1. The database is opened with `readOnly: true`, so the file cannot be
 *    mutated even if a statement slips past the checks below.
 * 2. A statement allowlist admits only `SELECT` / `WITH` / `PRAGMA`, and more
 *    than one statement is refused outright. `ATTACH` and `DETACH` are named
 *    explicitly because `ATTACH` is the usual way to reach a second file from
 *    a read-only handle.
 * 3. A row cap keeps a wide table from filling the context window.
 *
 * Layer 1 is the real boundary; layers 2 and 3 exist so that a future change
 * to (2) does not quietly become a write path.
 */

// Loaded through Node's loader rather than a plain import: Vite strips the
// `node:` prefix and then fails to resolve `sqlite`, which breaks the test run
// even though tsc is happy. `createRequire` bypasses the bundler entirely.
const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as { DatabaseSync: typeof DatabaseSyncCtor };

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const ALLOWED_PREFIX = /^(select|with|pragma)\b/i;
const FORBIDDEN = /\b(attach|detach|vacuum|insert|update|delete|drop|alter|create|replace|reindex)\b/i;

interface QueryInput {
  path?: unknown;
  sql?: unknown;
  limit?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

/** Strip a trailing semicolon and reject any embedded statement separator. */
function singleStatement(sql: string): { statement: string } | { error: string } {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  if (trimmed === "") return { error: "sql must not be empty" };
  if (trimmed.includes(";")) return { error: "sql must be a single statement" };
  if (!ALLOWED_PREFIX.test(trimmed)) return { error: "only SELECT / WITH / PRAGMA statements are allowed" };
  if (FORBIDDEN.test(trimmed)) return { error: "statement keyword not allowed in a read-only query" };
  return { statement: trimmed };
}

/** JSON with BigInt rendered as a string, since SQLite can return int64 values. */
function toJson(value: unknown): string {
  return JSON.stringify(value, (_key, raw) => (typeof raw === "bigint" ? raw.toString() : raw));
}

export const querySqliteTool: Tool = {
  name: "query_sqlite",
  description:
    "Run one read-only SQL statement against a SQLite file inside the working directory and return the rows as JSON.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "SQLite database path relative to the working directory." },
      sql: { type: "string", description: "A single SELECT / WITH / PRAGMA statement." },
      limit: { type: "number", description: "Row cap (default 50, max 500)." },
    },
    required: ["path", "sql"],
  },
  dangerLevel: 0,
  outputContract: { requiredFields: ["rowCount", "rows"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as QueryInput;
    if (typeof args.path !== "string") return fail("path must be a string");
    if (typeof args.sql !== "string") return fail("sql must be a string");

    const abs = resolveWithinCwd(ctx.cwd, args.path);
    if (!abs) return fail(`path outside cwd: ${args.path}`);
    const backend = backendForContext(ctx);
    if (!backend.capabilities.localFiles) {
      return fail(`query_sqlite requires a local backend; backend "${backend.id}" cannot open host SQLite files`);
    }

    const parsed = singleStatement(args.sql);
    if ("error" in parsed) return fail(parsed.error);

    const rawLimit = typeof args.limit === "number" ? args.limit : DEFAULT_LIMIT;
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) return fail("limit must be a positive number");
    const limit = Math.min(Math.floor(rawLimit), MAX_LIMIT);

    let db: InstanceType<typeof DatabaseSync> | undefined;
    try {
      db = new DatabaseSync(abs, { readOnly: true });
      const statement = db.prepare(parsed.statement);
      const rows = statement.all() as Array<Record<string, unknown>>;
      const rowCount = rows.length;
      const visible = rows.slice(0, limit);
      const columns = visible.length > 0 ? Object.keys(visible[0] as object) : [];
      const payload = {
        rowCount,
        truncated: rowCount > limit,
        columns,
        rows: visible,
      };
      return { ok: true, output: toJson(payload), truncated: false };
    } catch (e) {
      return fail((e as Error).message);
    } finally {
      if (db) {
        try {
          db.close();
        } catch {
          // Closing a read-only handle cannot lose data; ignore.
        }
      }
    }
  },
};
