import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { InMemoryEventLog } from "./event-log.js";
import type { EventLog, PendingEffect } from "./event-log.js";
import type { LogEvent } from "./events.js";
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
        memory.append(JSON.parse(line) as LogEvent);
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
    this.memory.append(event);
    appendFileSync(this.path, `${JSON.stringify(event)}\n`);
  }

  replayMessages(): Message[] {
    return this.memory.replayMessages();
  }

  pendingEffects(): PendingEffect[] {
    return this.memory.pendingEffects();
  }
}
