import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SemanticMemory } from "./types.js";

/**
 * Append-only semantic memory store (ADR-0007). JSONL-backed: one memory per
 * line, the file is the durable source of truth. Dream writes here; a later
 * retrieval tool reads here (search is out of scope for this unit).
 */
export class SemanticMemoryStore {
  private path: string;
  private entries: SemanticMemory[];

  private constructor(path: string, entries: SemanticMemory[]) {
    this.path = path;
    this.entries = entries;
  }

  static create(path: string): SemanticMemoryStore {
    return new SemanticMemoryStore(path, []);
  }

  static load(path: string): SemanticMemoryStore {
    const entries: SemanticMemory[] = [];
    if (!existsSync(path)) return new SemanticMemoryStore(path, entries);

    const lines = readFileSync(path, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line) continue;
      try {
        entries.push(JSON.parse(line) as SemanticMemory);
      } catch (e) {
        throw new Error(`corrupt memory store at ${path}:${i + 1}: ${(e as Error).message}`);
      }
    }
    return new SemanticMemoryStore(path, entries);
  }

  get memories(): readonly SemanticMemory[] {
    return this.entries;
  }

  append(entry: SemanticMemory): void {
    this.entries.push(entry);
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
  }
}
