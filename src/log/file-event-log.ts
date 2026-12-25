import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { InMemoryEventLog, stampEvent } from "./event-log.js";
import type { EventLog, PendingEffect } from "./event-log.js";
import type { LogEvent } from "./events.js";
import { GENESIS_HASH, chainEvents, sealEvent } from "./hash-chain.js";
import type { Message } from "../types.js";

/**
 * JSONL-backed event log (M4-1): append-only, one JSON event per line. The
 * file is the durable source of truth; memory mirrors it for replay/pending.
 */
export class FileEventLog implements EventLog {
  private memory: InMemoryEventLog;
  private path: string;

  private constructor(path: string, memory: InMemoryEventLog) {
    this.path = path;
    this.memory = memory;
  }

  static create(path: string): FileEventLog {
    writeFileSync(path, "");
    return new FileEventLog(path, new InMemoryEventLog());
  }

  static load(path: string): FileEventLog {
    const memory = new InMemoryEventLog();
    if (!existsSync(path)) return new FileEventLog(path, memory);

    const lines = readFileSync(path, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line) continue;
      try {
        // Recorded events go back as written: an old log must not be re-dated.
        memory.appendRecorded(JSON.parse(line) as LogEvent);
      } catch (e) {
        throw new Error(`corrupt event log at ${path}:${i + 1}: ${(e as Error).message}`);
      }
    }
    return new FileEventLog(path, memory);
  }

  get events(): readonly LogEvent[] {
    return this.memory.events;
  }

  append(event: LogEvent): void {
    // The file and the memory mirror must hold the same event, time stamp and
    // chain fields included. A log written before hash chains existed starts a
    // fresh chain from genesis on its first new append.
    const stored = stampEvent(event);
    const last = this.memory.events[this.memory.events.length - 1];
    const prev = typeof last?.hash === "string" ? last.hash : GENESIS_HASH;
    const sealed = sealEvent(stored, prev);
    this.memory.appendRecorded(sealed);
    appendFileSync(this.path, `${JSON.stringify(sealed)}\n`);
  }

  replayMessages(): Message[] {
    return this.memory.replayMessages();
  }

  pendingEffects(): PendingEffect[] {
    return this.memory.pendingEffects();
  }

  /** Archive early events to a parent file and keep a compacted child (M5-2). */
  rotate(summary: string, keepCount: number, parentPath: string): FileEventLog {
    const events = this.memory.events;
    const cut = Math.max(0, events.length - keepCount);
    if (cut <= 0) return this;

    const parentMemory = new InMemoryEventLog();
    for (const e of events.slice(0, cut)) parentMemory.appendRecorded(e);
    const parent = new FileEventLog(parentPath, parentMemory);
    parent.writeAll();

    const childMemory = new InMemoryEventLog();
    childMemory.append({ type: "compaction", summary, compactedCount: cut, parent: parentPath });
    for (const e of events.slice(cut)) childMemory.appendRecorded(e);
    const child = new FileEventLog(this.path, childMemory);
    child.writeAll();
    return child;
  }

  /**
   * Atomically rewrite the file via a temp file + rename (crash-safe). The
   * events are re-chained from genesis so the rewritten file verifies on its
   * own, and the memory mirror is rebuilt from the sealed events so a later
   * append continues the chain that is actually on disk.
   */
  private writeAll(): void {
    const sealed = chainEvents(this.memory.events);
    const reborn = new InMemoryEventLog();
    for (const e of sealed) reborn.appendRecorded(e);
    this.memory = reborn;
    const lines = sealed.map((e) => JSON.stringify(e));
    const content = lines.length ? `${lines.join("\n")}\n` : "";
    const tmp = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, content);
      renameSync(tmp, this.path);
    } catch (e) {
      try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
      throw e;
    }
  }
}
