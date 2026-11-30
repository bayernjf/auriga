import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventLog } from "../src/log/file-event-log.js";

let dirs: string[] = [];

function tmpFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-log-"));
  dirs.push(dir);
  return join(dir, "events.jsonl");
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("FileEventLog", () => {
  it("persists events and restores them via load", () => {
    const path = tmpFile();
    const log = FileEventLog.create(path);
    log.append({ type: "goal", message: { role: "user", content: "do it" } });
    log.append({ type: "assistant", message: { role: "assistant", content: "done" } });

    const restored = FileEventLog.load(path);
    expect(restored.events).toEqual(log.events);
    expect(restored.replayMessages()).toEqual([
      { role: "user", content: "do it" },
      { role: "assistant", content: "done" },
    ]);
  });

  it("loads an empty log when the file does not exist", () => {
    const log = FileEventLog.load(tmpFile());
    expect(log.events).toEqual([]);
    expect(log.replayMessages()).toEqual([]);
    expect(log.pendingEffects()).toEqual([]);
  });

  it("restores pendingEffects across reload", () => {
    const path = tmpFile();
    const log = FileEventLog.create(path);
    log.append({ type: "tool_intent", call: { id: "c", name: "noop", arguments: {} }, effectId: "e1" });

    const restored = FileEventLog.load(path);
    expect(restored.pendingEffects()).toEqual([
      { call: { id: "c", name: "noop", arguments: {} }, effectId: "e1" },
    ]);
  });

  it("throws on a corrupt line with the line number", () => {
    const path = tmpFile();
    writeFileSync(path, '{"type":"goal","message":{"role":"user","content":"ok"}}\n{not json}\n');
    expect(() => FileEventLog.load(path)).toThrow(/corrupt event log.*:2/);
  });

  it("rotates early events to a parent file and keeps a compacted child", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-log-"));
    dirs.push(dir);
    const path = join(dir, "events.jsonl");
    const parentPath = join(dir, "parent.jsonl");

    const log = FileEventLog.create(path);
    for (let i = 0; i < 6; i++) {
      log.append({ type: "goal", message: { role: "user", content: `m${i}` } });
    }

    const child = log.rotate("sum", 2, parentPath);

    expect(child.events).toHaveLength(3);
    expect(child.events[0]?.type).toBe("compaction");
    expect(FileEventLog.load(parentPath).events).toHaveLength(4);
    const reloaded = FileEventLog.load(path);
    expect(reloaded.events).toHaveLength(3);
    expect(reloaded.events[0]?.type).toBe("compaction");
  });

  it("rotates atomically without leaving temp files", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-log-"));
    dirs.push(dir);
    const path = join(dir, "events.jsonl");
    const parentPath = join(dir, "parent.jsonl");

    const log = FileEventLog.create(path);
    for (let i = 0; i < 5; i++) log.append({ type: "goal", message: { role: "user", content: `m${i}` } });
    log.rotate("sum", 1, parentPath);

    const files = readdirSync(dir).sort();
    expect(files.filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(files).toEqual(["events.jsonl", "parent.jsonl"]);
  });
});
