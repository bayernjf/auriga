import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

/**
 * Persistent store for desired MCP resource subscriptions across process
 * restarts (2025-06-18 session re-subscription and 2026-07-28 subscriptions/listen).
 */
export interface McpSubscriptionStore {
  load(serverKey: string): Promise<string[]>;
  save(serverKey: string, uris: readonly string[]): Promise<void>;
}

/** Minimal non-secret server identity fields used to derive a stable store key. */
export interface McpSubscriptionServerIdentity {
  name: string;
  command?: string;
  args?: readonly string[];
  url?: string;
  transport?: string;
}

/** Default on-disk location used by CLI/ACP connections (`connectMcpServers`). */
export function defaultMcpSubscriptionFile(): string {
  return resolve(homedir(), ".auriga", "mcp-subscriptions.json");
}

/**
 * Stable per-server key: readable server name plus a SHA-256 digest of the
 * connection identity (command+args or transport+url) WITHOUT env/headers
 * (which carry credentials) and WITHOUT writing the raw URL/args to the key.
 */
export function mcpSubscriptionServerKey(identity: McpSubscriptionServerIdentity): string {
  const canonical = typeof identity.command === "string"
    ? JSON.stringify({ t: "stdio", command: identity.command, args: identity.args ?? [] })
    : JSON.stringify({ t: identity.transport ?? "http", url: identity.url ?? "" });
  const digest = createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  return `${identity.name}:${digest}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface StoredDocument {
  version: 1;
  servers: Record<string, string[]>;
}

function parseDocument(text: string): StoredDocument {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed) && isRecord(parsed.servers)) {
      const servers: Record<string, string[]> = {};
      for (const [key, value] of Object.entries(parsed.servers)) {
        if (Array.isArray(value)) {
          const uris = value.filter((u): u is string => typeof u === "string" && u.length > 0);
          servers[key] = [...new Set(uris)].sort();
        }
      }
      return { version: 1, servers };
    }
  } catch {
    // Corrupted file is treated as empty state so server startup never fails.
  }
  return { version: 1, servers: {} };
}

class FileMcpSubscriptionStore implements McpSubscriptionStore {
  readonly filePath: string;
  /** Serialize all operations of this file within the process. */
  private queue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = resolve(filePath);
  }

  load(serverKey: string): Promise<string[]> {
    return this.runExclusive(async () => {
      const doc = await this.readFromDisk();
      return [...(doc.servers[serverKey] ?? [])];
    });
  }

  save(serverKey: string, uris: readonly string[]): Promise<void> {
    return this.runExclusive(async () => {
      // Re-read fresh from disk inside the write transaction so concurrent
      // updates to other server keys (even from another process) are preserved.
      const doc = await this.readFromDisk();
      const unique = [...new Set(uris.filter((u) => typeof u === "string" && u.length > 0))].sort();
      if (unique.length > 0) doc.servers[serverKey] = unique;
      else delete doc.servers[serverKey];
      await this.writeAtomic(doc);
    });
  }

  private async readFromDisk(): Promise<StoredDocument> {
    try {
      const text = await readFile(this.filePath, "utf8");
      return parseDocument(text);
    } catch {
      return { version: 1, servers: {} };
    }
  }

  private async writeAtomic(doc: StoredDocument): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, this.filePath);
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

const sharedStores = new Map<string, FileMcpSubscriptionStore>();

/**
 * Return the process-wide store for `filePath` so multiple `McpClient` instances
 * sharing one file serialize their writes instead of racing each other.
 */
export function createFileMcpSubscriptionStore(filePath: string): McpSubscriptionStore {
  const abs = resolve(filePath);
  const existing = sharedStores.get(abs);
  if (existing) return existing;
  const created = new FileMcpSubscriptionStore(abs);
  sharedStores.set(abs, created);
  return created;
}
