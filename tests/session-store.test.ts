import { afterEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  InvalidSessionIdError,
  SessionExistsError,
  SessionNotFoundError,
  SessionStore,
  cwdKey,
  isSessionId,
  sessionRoot,
} from "../src/host/session/store.js";
import { makeTempDir } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-session-store-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function store(cwd: string, root: string): SessionStore {
  return new SessionStore({ cwd, root });
}

describe("session directory layout", () => {
  it("keys a workspace by the first 16 hex digits of the SHA-256 of its absolute path", () => {
    const cwd = tempDir();
    const expected = createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 16);
    expect(cwdKey(cwd)).toBe(expected);
    expect(cwdKey(cwd)).toMatch(/^[0-9a-f]{16}$/);
    // Trailing separators and relative spellings resolve to the same workspace.
    expect(cwdKey(`${cwd}/`)).toBe(cwdKey(cwd));
    expect(cwdKey(join(cwd, "sub", ".."))).toBe(cwdKey(cwd));
  });

  it("puts the tree under ~/.auriga/sessions", () => {
    expect(sessionRoot("/home/someone")).toBe(join("/home/someone", ".auriga", "sessions"));
  });

  it("accepts only UUIDs as session ids", () => {
    expect(isSessionId(randomUUID())).toBe(true);
    expect(isSessionId("not-a-uuid")).toBe(false);
    expect(isSessionId("../../etc/passwd")).toBe(false);
  });

  it("refuses an id that could escape the session directory", () => {
    const s = store(tempDir(), tempDir());
    expect(() => s.pathFor("../../escape")).toThrow(InvalidSessionIdError);
    expect(() => s.create("nope")).toThrow(InvalidSessionIdError);
  });
});

describe("SessionStore.create", () => {
  it("writes the session under <root>/<cwdKey>/<sessionId>.jsonl", () => {
    const cwd = tempDir();
    const root = tempDir();
    const s = store(cwd, root);
    const created = s.create();

    expect(created.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(created.path).toBe(join(root, cwdKey(cwd), `${created.id}.jsonl`));
    expect(existsSync(created.path)).toBe(true);
    expect(s.exists(created.id)).toBe(true);

    // The file is plain FileEventLog JSONL, so --dream / --improve can read it.
    created.log.append({ type: "goal", message: { role: "user", content: "say hi" } });
    const lines = readFileSync(created.path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: "goal", message: { content: "say hi" } });
  });

  it("records the cwd so a listing can recover it", () => {
    const cwd = tempDir();
    const s = store(cwd, tempDir());
    s.create();
    expect(readFileSync(join(s.dir, "cwd.txt"), "utf8").trim()).toBe(resolve(cwd));
  });

  it("never overwrites an existing session", () => {
    const s = store(tempDir(), tempDir());
    const id = randomUUID();
    const first = s.create(id);
    first.log.append({ type: "goal", message: { role: "user", content: "first run" } });

    expect(() => s.create(id)).toThrow(SessionExistsError);
    expect(readFileSync(first.path, "utf8")).toContain("first run");
  });
});

describe("SessionStore.load", () => {
  it("reads back the events of a session", () => {
    const s = store(tempDir(), tempDir());
    const created = s.create();
    created.log.append({ type: "goal", message: { role: "user", content: "say hi" } });
    created.log.append({ type: "assistant", message: { role: "assistant", content: "hi" } });

    const loaded = s.load(created.id);
    expect(loaded.events.map((e) => e.type)).toEqual(["goal", "assistant"]);
    expect(loaded.replayMessages()).toHaveLength(2);
  });

  it("fails on a session that is not there", () => {
    const s = store(tempDir(), tempDir());
    expect(() => s.load(randomUUID())).toThrow(SessionNotFoundError);
  });
});

describe("SessionStore.list", () => {
  it("lists newest first with the first goal as title", () => {
    const s = store(tempDir(), tempDir());
    const older = s.create();
    older.log.append({ type: "goal", message: { role: "user", content: "older goal" } });
    const newer = s.create();
    const longGoal = "x".repeat(200);
    newer.log.append({ type: "goal", message: { role: "user", content: longGoal } });

    // Pin the times: two writes inside the same millisecond are not ordered.
    const past = new Date(Date.now() - 60_000);
    utimesSync(older.path, past, past);

    const listed = s.list();
    expect(listed.map((entry) => entry.sessionId)).toEqual([newer.id, older.id]);
    expect(listed[0]!.title).toBe("x".repeat(80));
    expect(listed[1]!.title).toBe("older goal");
    expect(listed[0]!.cwd).toBe(s.cwd);
    expect(s.latest()?.sessionId).toBe(newer.id);
  });

  it("is empty before anything ran", () => {
    const s = store(tempDir(), tempDir());
    expect(s.list()).toEqual([]);
    expect(s.latest()).toBeUndefined();
  });

  it("lists every workspace and recovers each cwd", () => {
    const root = tempDir();
    const first = store(tempDir(), root);
    const second = store(tempDir(), root);
    const a = first.create();
    a.log.append({ type: "goal", message: { role: "user", content: "in first" } });
    const b = second.create();
    b.log.append({ type: "goal", message: { role: "user", content: "in second" } });

    const all = first.listAll();
    expect(all).toHaveLength(2);
    expect(new Map(all.map((e) => [e.title, e.cwd]))).toEqual(
      new Map([
        ["in first", first.cwd],
        ["in second", second.cwd],
      ]),
    );
  });

  it("still lists a workspace whose cwd marker is gone", () => {
    const root = tempDir();
    const s = store(tempDir(), root);
    const created = s.create();
    created.log.append({ type: "goal", message: { role: "user", content: "orphan" } });
    rmSync(join(s.dir, "cwd.txt"), { force: true });

    expect(s.listAll()).toEqual([
      expect.objectContaining({ sessionId: created.id, cwd: "", title: "orphan" }),
    ]);
  });
});

describe("SessionStore.delete", () => {
  it("removes the file and is idempotent", () => {
    const s = store(tempDir(), tempDir());
    const created = s.create();
    expect(s.delete(created.id)).toBe(true);
    expect(existsSync(created.path)).toBe(false);
    expect(s.delete(created.id)).toBe(false);
  });
});

describe("SessionStore with a hand-written file", () => {
  it("ignores files that are not sessions", () => {
    const s = store(tempDir(), tempDir());
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(join(s.dir, "notes.txt"), "not a session\n");
    writeFileSync(join(s.dir, "not-a-uuid.jsonl"), "{}\n");
    expect(s.list()).toEqual([]);
  });
});
