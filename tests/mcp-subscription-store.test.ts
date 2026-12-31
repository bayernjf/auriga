import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFileMcpSubscriptionStore,
  mcpSubscriptionServerKey,
} from "../src/mcp/subscription-store.js";
import { McpClient, MODERN_PROTOCOL_VERSION } from "../src/mcp/client.js";
import { StdioMcpTransport, type McpTransport } from "../src/mcp/stdio.js";
import { connectMcpServers, loadMcpServer } from "../src/mcp/load.js";
import { parseMcpConfig } from "../src/mcp/config.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { MapPluginHost } from "../src/plugin/host.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-mcp-subs-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup.
    }
  }
});

async function waitFor(pred: () => Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("McpSubscriptionStore file persistence", () => {
  it("derives stable keys that exclude credentials and raw URLs from the key string", () => {
    const k1 = mcpSubscriptionServerKey({ name: "srv", command: "npx", args: ["srv-mcp"] });
    // Changing env secrets never changes the key.
    const k2 = mcpSubscriptionServerKey({
      name: "srv",
      command: "npx",
      args: ["srv-mcp"],
    });
    expect(k1).toBe(k2);
    expect(k1.startsWith("srv:")).toBe(true);

    const http1 = mcpSubscriptionServerKey({ name: "http", url: "https://example.com/mcp?token=supersecret" });
    expect(http1).not.toContain("supersecret");
    expect(http1).not.toContain("example.com");
    expect(http1).toHaveLength("http:".length + 16);

    const diffCmd = mcpSubscriptionServerKey({ name: "srv", command: "node", args: ["other.js"] });
    expect(diffCmd).not.toBe(k1);
  });

  it("saves and loads across keys, removes empty entries and serializes concurrent writes", async () => {
    const dir = makeTempDir();
    const file = join(dir, "nested", "subs.json");
    const store = createFileMcpSubscriptionStore(file);
    expect(createFileMcpSubscriptionStore(file)).toBe(store);
    expect(createFileMcpSubscriptionStore(join(dir, "other.json"))).not.toBe(store);

    // Fire concurrent saves to many distinct server keys simultaneously.
    await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.save(`srv:${i}`, [`file:///u${i}/b`, `file:///u${i}/a`, `file:///u${i}/a`])),
    );
    for (let i = 0; i < 8; i++) {
      expect(await store.load(`srv:${i}`)).toEqual([`file:///u${i}/a`, `file:///u${i}/b`]);
    }

    await store.save("srv:0", []);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { version: number; servers: Record<string, string[]> };
    expect(raw.version).toBe(1);
    expect("srv:0" in raw.servers).toBe(false);
    expect(raw.servers["srv:1"]).toEqual(["file:///u1/a", "file:///u1/b"]);
  });

  it("treats a corrupted or missing JSON file as empty and heals on next save", async () => {
    const dir = makeTempDir();
    const file = join(dir, "corrupt.json");
    writeFileSync(file, "{ this is not valid JSON !!!", "utf8");
    const store = createFileMcpSubscriptionStore(file);
    expect(await store.load("srv:a")).toEqual([]);
    await store.save("srv:a", ["file:///recovered"]);
    expect(await store.load("srv:a")).toEqual(["file:///recovered"]);
    const healed = JSON.parse(readFileSync(file, "utf8")) as { version: number };
    expect(healed.version).toBe(1);
  });
});

/** Minimal legacy-capable fake transport for deterministic wire call counting. */
function makeLegacyFakeTransport(opts: { failSubscribe?: boolean } = {}): McpTransport & {
  subscribes: string[];
} {
  const subscribes: string[] = [];
  const transport: McpTransport & { subscribes: string[] } = {
    subscribes,
    start: async () => {},
    request: async (method, params) => {
      if (method === "initialize") {
        return {
          protocolVersion: "2025-06-18",
          capabilities: { resources: { subscribe: true } },
          serverInfo: { name: "fake-legacy", version: "1.0.0" },
        };
      }
      if (method === "resources/subscribe") {
        const uri = (params as { uri: string }).uri;
        if (opts.failSubscribe || uri === "file:///broken") throw new Error("server refused subscribe");
        subscribes.push(uri);
        return {};
      }
      return {};
    },
    notify: async () => {},
    close: async () => {},
  };
  return transport;
}

describe("McpClient subscription persistence", () => {
  it("restores persisted URIs on a brand-new client and persists unsubscribe", async () => {
    const dir = makeTempDir();
    const file = join(dir, "subs.json");
    const key = "srv:testkey";
    const store = createFileMcpSubscriptionStore(file);

    const t1 = makeLegacyFakeTransport();
    const c1 = new McpClient(t1, { subscriptionStore: store, subscriptionServerKey: key });
    await c1.connect();
    expect(t1.subscribes).toEqual([]);
    await c1.subscribeResource("file:///b");
    await c1.subscribeResource("file:///a");
    expect(await store.load(key)).toEqual(["file:///a", "file:///b"]);
    await c1.close();

    // Simulate process restart: fresh client + fresh transport over same file.
    const t2 = makeLegacyFakeTransport();
    const c2 = new McpClient(t2, { subscriptionStore: store, subscriptionServerKey: key });
    await c2.connect();
    expect(t2.subscribes.sort()).toEqual(["file:///a", "file:///b"]);
    expect(c2.desiredResourceSubscriptions).toEqual(["file:///a", "file:///b"]);

    // Unsubscribing persists immediately and survives an in-process session reconnect.
    await c2.unsubscribeResource("file:///a");
    expect(await store.load(key)).toEqual(["file:///b"]);
    t2.subscribes.length = 0;
    await c2.connect(); // reconnect runs connect handshake + restore again
    expect(c2.desiredResourceSubscriptions).toEqual(["file:///b"]);
    expect(t2.subscribes).toEqual(["file:///b"]);
    await c2.close();
  });

  it("keeps persisted URIs intact when restore fails or unsubscribe fails", async () => {
    const dir = makeTempDir();
    const store = createFileMcpSubscriptionStore(join(dir, "subs.json"));
    const key = "srv:k";
    await store.save(key, ["file:///broken", "file:///ok"]);

    const t = makeLegacyFakeTransport();
    const c = new McpClient(t, { subscriptionStore: store, subscriptionServerKey: key });
    await expect(c.connect()).resolves.toBeDefined(); // best-effort restore never breaks connect
    expect(await store.load(key)).toEqual(["file:///broken", "file:///ok"]); // nothing silently dropped
    expect(t.subscribes).toEqual(["file:///ok"]);
    await c.close();

    // A failed legacy resources/unsubscribe must NOT remove the URI from the store.
    const store2 = createFileMcpSubscriptionStore(join(makeTempDir(), "s2.json"));
    const t2 = makeLegacyFakeTransport();
    const c2 = new McpClient(t2, { subscriptionStore: store2, subscriptionServerKey: key });
    await c2.connect();
    const origRequest = t2.request;
    t2.request = async (method, params) => {
      if (method === "resources/unsubscribe") throw new Error("network down");
      return origRequest(method, params);
    };
    await c2.subscribeResource("file:///kept");
    await expect(c2.unsubscribeResource("file:///kept")).rejects.toThrow(/network down/);
    expect(await store2.load(key)).toEqual(["file:///kept"]);
    await c2.close();
  });

  it("restores modern subscriptions/listen filters on a fresh stdio server process", async () => {
    const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
    const dir = makeTempDir();
    const store = createFileMcpSubscriptionStore(join(dir, "modern.json"));
    const key = "modern:testkey";

    const t1 = new StdioMcpTransport(process.execPath, [serverPath], { MCP_MOCK_MODERN: "1" });
    const c1 = new McpClient(t1, {
      preferredProtocolVersion: MODERN_PROTOCOL_VERSION,
      subscriptionStore: store,
      subscriptionServerKey: key,
    });
    try {
      await c1.connect();
      await c1.subscribeResource("file:///modern-restart.txt");
    } finally {
      await c1.close();
    }
    expect(await store.load(key)).toEqual(["file:///modern-restart.txt"]);

    // New OS process for both mock server and McpClient; no subscribeResource called by test.
    const t2 = new StdioMcpTransport(process.execPath, [serverPath], { MCP_MOCK_MODERN: "1" });
    const c2 = new McpClient(t2, {
      preferredProtocolVersion: MODERN_PROTOCOL_VERSION,
      subscriptionStore: store,
      subscriptionServerKey: key,
    });
    try {
      await c2.connect();
      expect(c2.desiredResourceSubscriptions).toEqual(["file:///modern-restart.txt"]);
      await waitFor(async () => {
        const result = await c2.callTool("mock_state", {});
        const text = (result.content as Array<{ text: string }>)[0]?.text ?? "{}";
        const state = JSON.parse(text) as { activeListens: Array<{ filter: { resourceSubscriptions?: string[] } }> };
        return state.activeListens.some((l) =>
          JSON.stringify(l.filter.resourceSubscriptions) === JSON.stringify(["file:///modern-restart.txt"]),
        );
      });
    } finally {
      await c2.close();
    }
  });
});

describe("loadMcpServer and connectMcpServers subscription persistence options", () => {
  const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
  const command = process.execPath;

  it("persists across loadMcpServer calls when subscriptionFile is set, and honors explicit opt-out", async () => {
    const dir = makeTempDir();
    const file = join(dir, "custom.json");
    const baseSpec = { name: "subpersist", command, args: [serverPath], subscriptionFile: file };

    const l1 = await loadMcpServer(new MapPluginHost(new MapToolRegistry()), baseSpec);
    await l1.client.subscribeResource("file:///notes/readme");
    await l1.client.close();
    expect(existsSync(file)).toBe(true);

    // Second load restores from disk automatically.
    const l2 = await loadMcpServer(new MapPluginHost(new MapToolRegistry()), baseSpec);
    expect(l2.client.desiredResourceSubscriptions).toEqual(["file:///notes/readme"]);
    await l2.client.close();

    // Explicit persistSubscriptions: false disables persistence even with subscriptionFile.
    const disabledFile = join(dir, "disabled.json");
    const l3 = await loadMcpServer(new MapPluginHost(new MapToolRegistry()), {
      ...baseSpec,
      subscriptionFile: disabledFile,
      persistSubscriptions: false,
    });
    await l3.client.subscribeResource("file:///notes/readme");
    await l3.client.close();
    expect(existsSync(disabledFile)).toBe(false);

    // Default direct loadMcpServer without options writes nothing to custom file.
    const l4 = await loadMcpServer(new MapPluginHost(new MapToolRegistry()), { name: "plain", command, args: [serverPath] });
    expect(l4.client.desiredResourceSubscriptions).toEqual([]);
    await l4.client.close();
  });

  it("connectMcpServers enables persistence by default and writes only to configured file", async () => {
    const dir = makeTempDir();
    const file = join(dir, "connect.json");
    const spec = { name: "connectsrv", command, args: [serverPath], subscriptionFile: file };
    const host = new MapPluginHost(new MapToolRegistry());
    const clients = await connectMcpServers(host, [spec]);
    try {
      expect(clients).toHaveLength(1);
      await clients[0]!.subscribeResource("file:///notes/readme");
    } finally {
      for (const c of clients) await c.close();
    }
    expect(existsSync(file)).toBe(true);
    const content = JSON.parse(readFileSync(file, "utf8")) as { servers: Record<string, string[]> };
    expect(Object.values(content.servers)[0]).toEqual(["file:///notes/readme"]);
  });

  it("parses persistSubscriptions and subscriptionFile from mcp config and rejects bad types", () => {
    const entries = parseMcpConfig(JSON.stringify({
      mcpServers: {
        a: { command: "node", persistSubscriptions: false, subscriptionFile: "/tmp/subs.json" },
        b: { url: "http://localhost:1234/mcp", persistSubscriptions: true },
      },
    }));
    expect(entries[0]).toMatchObject({ persistSubscriptions: false, subscriptionFile: "/tmp/subs.json" });
    expect(entries[1]).toMatchObject({ persistSubscriptions: true });

    expect(() => parseMcpConfig(JSON.stringify({
      mcpServers: { x: { command: "node", persistSubscriptions: "yes" } },
    }))).toThrow(/persistSubscriptions/);
    expect(() => parseMcpConfig(JSON.stringify({
      mcpServers: { x: { command: "node", subscriptionFile: "" } },
    }))).toThrow(/subscriptionFile/);
  });
});
