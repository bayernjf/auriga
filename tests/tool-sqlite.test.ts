import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncCtor } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { querySqliteTool } from "../src/tools/builtin/query-sqlite.js";
import type { ToolContext } from "../src/types.js";

const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire("node:sqlite") as { DatabaseSync: typeof DatabaseSyncCtor };

let dir: string;
const dbFile = (): string => join(dir, "sample.db");
const ctx = (): ToolContext => ({ cwd: dir });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "auriga-sqlite-"));
  // Fixture database written outside the tool, so the read-only path is tested
  // against a file the tool could not have created.
  const db = new DatabaseSync(dbFile());
  db.exec("create table people (id integer primary key, name text, score integer)");
  db.exec("insert into people (name, score) values ('ada', 9), ('bob', 7), ('cid', 5)");
  db.close();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function query(sql: string, extra: Record<string, unknown> = {}) {
  return querySqliteTool.execute({ path: "sample.db", sql, ...extra }, ctx());
}

describe("query_sqlite — reading", () => {
  it("returns rows as JSON with a row count", async () => {
    const result = await query("select name, score from people order by score desc");
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as { rowCount: number; rows: Array<{ name: string }> };
    expect(payload.rowCount).toBe(3);
    expect(payload.rows.map(r => r.name)).toEqual(["ada", "bob", "cid"]);
  });

  it("caps returned rows but reports the true count", async () => {
    const result = await query("select * from people", { limit: 2 });
    const payload = JSON.parse(result.output) as { rowCount: number; truncated: boolean; rows: unknown[] };
    expect(payload.rowCount).toBe(3);
    expect(payload.truncated).toBe(true);
    expect(payload.rows).toHaveLength(2);
  });

  it("accepts a trailing semicolon", async () => {
    const result = await query("select count(*) as n from people;");
    expect(result.ok).toBe(true);
    expect(result.output).toContain('"n":3');
  });

  it("accepts a CTE", async () => {
    const result = await query("with high as (select name from people where score > 6) select count(*) as n from high");
    expect(result.ok).toBe(true);
    expect(result.output).toContain('"n":2');
  });
});

describe("query_sqlite — refusing writes", () => {
  it("refuses statements that are not reads", async () => {
    for (const sql of [
      "insert into people (name) values ('x')",
      "delete from people",
      "drop table people",
      "update people set score = 0",
      "create table x (a)",
    ]) {
      const result = await query(sql);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/only SELECT \/ WITH \/ PRAGMA|not allowed/);
    }
  });

  it("refuses a data-modifying CTE hidden behind WITH", async () => {
    const result = await query("with x as (select 1) delete from people");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not allowed");
  });

  it("refuses ATTACH, the usual way to reach a second file", async () => {
    const result = await query("attach database 'other.db' as other");
    expect(result.ok).toBe(false);
  });

  it("refuses more than one statement", async () => {
    const result = await query("select 1; select 2");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("single statement");
  });

  it("leaves the fixture file unchanged after refused writes", async () => {
    await query("delete from people");
    const after = new DatabaseSync(dbFile(), { readOnly: true });
    const rows = after.prepare("select count(*) as n from people").all() as Array<{ n: number }>;
    after.close();
    expect(rows[0]?.n).toBe(3);
  });
});

describe("query_sqlite — path and handle safety", () => {
  it("refuses a path outside the working directory", async () => {
    const result = await querySqliteTool.execute({ path: "../escape.db", sql: "select 1" }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error).toContain("outside cwd");
  });

  it("fails cleanly when the file does not exist (read-only open will not create it)", async () => {
    const result = await querySqliteTool.execute({ path: "missing.db", sql: "select 1" }, ctx());
    expect(result.ok).toBe(false);
  });

  it("refuses an empty statement", async () => {
    const result = await query("   ");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("must not be empty");
  });
});
