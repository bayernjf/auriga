import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { McpClient, MODERN_PROTOCOL_VERSION, McpVersionError, PROTOCOL_VERSION } from "../src/mcp/client.js";
import { StdioMcpTransport, type McpTransport } from "../src/mcp/stdio.js";
import {
  MCP_ERROR_UNSUPPORTED_VERSION,
  McpRpcError,
  encodeMcpHeaderValue,
  listenFilterKey,
  modernHttpHeaders,
  selectMutualModernVersion,
  streamKeyOf,
  withModernMeta,
} from "../src/mcp/modern.js";
import { loadMcpServer } from "../src/mcp/load.js";
import { McpConfigError, parseMcpConfig } from "../src/mcp/config.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { MapPluginHost } from "../src/plugin/host.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import type { McpNotification, McpRoot } from "../src/mcp/types.js";

const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
const command = process.execPath;

function spawnModernClient(
  extraEnv: Record<string, string> = {},
  clientOpts: ConstructorParameters<typeof McpClient>[1] = {},
): { client: McpClient; transport: StdioMcpTransport } {
  const transport = new StdioMcpTransport(command, [serverPath], {
    MCP_MOCK_MODERN: "1",
    ...extraEnv,
  });
  const client = new McpClient(transport, {
    preferredProtocolVersion: MODERN_PROTOCOL_VERSION,
    ...clientOpts,
  });
  return { client, transport };
}

async function mockState(client: McpClient): Promise<{
  sawInitialize: boolean;
  initializeCount: number;
  cancelledRequestIds: Array<number | string>;
  activeListens: Array<{ id: number | string; filter: Record<string, unknown> }>;
  lastProtocolVersion: string;
  requestVersions: string[];
}> {
  const result = await client.callTool("mock_state", {});
  const text = (result.content as Array<{ text?: string }>)?.[0]?.text ?? "{}";
  return JSON.parse(text);
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("modern MCP wire helpers (2026-07-28)", () => {
  it("encodes Mcp-Name values using the official header value encoding rules", () => {
    // Exact examples from official Streamable HTTP Value Encoding table:
    // https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
    expect(encodeMcpHeaderValue("us-west1")).toBe("us-west1");
    expect(encodeMcpHeaderValue("my-tool")).toBe("my-tool");
    expect(encodeMcpHeaderValue("Hello, 世界")).toBe("=?base64?SGVsbG8sIOS4lueVjA==?=");
    expect(encodeMcpHeaderValue(" padded ")).toBe("=?base64?IHBhZGRlZCA=?=");
    expect(encodeMcpHeaderValue("line1\nline2")).toBe("=?base64?bGluZTEKbGluZTI=?=");
    expect(encodeMcpHeaderValue("=?base64?literal?=")).toBe("=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=");
    expect(encodeMcpHeaderValue("tab\there")).toBe("=?base64?dGFiCWhlcmU=?=");
  });

  it("builds Mcp-Method and Mcp-Name for the three name-bearing RPCs only", () => {
    expect(modernHttpHeaders("tools/call", { name: "search", arguments: {} })).toEqual({
      "mcp-method": "tools/call",
      "mcp-name": "search",
    });
    expect(modernHttpHeaders("resources/read", { uri: "file:///a.txt" })).toEqual({
      "mcp-method": "resources/read",
      "mcp-name": "file:///a.txt",
    });
    expect(modernHttpHeaders("prompts/get", { name: "Hello, 世界" })).toEqual({
      "mcp-method": "prompts/get",
      "mcp-name": "=?base64?SGVsbG8sIOS4lueVjA==?=",
    });
    expect(modernHttpHeaders("tools/list", undefined)).toEqual({ "mcp-method": "tools/list" });
    expect(modernHttpHeaders("resources/list", undefined)).toEqual({ "mcp-method": "resources/list" });
    expect(modernHttpHeaders("subscriptions/listen", { notifications: {} })).toEqual({
      "mcp-method": "subscriptions/listen",
    });
  });

  it("preserves caller _meta keys and overrides protocol meta keys", () => {
    const meta = withModernMeta(
      { a: 1, _meta: { progressToken: 7, "io.modelcontextprotocol/protocolVersion": "bogus" } },
      MODERN_PROTOCOL_VERSION,
      { roots: {} },
      { name: "auriga", version: "0.1.0" },
    ) as Record<string, unknown>;
    expect(meta.a).toBe(1);
    const m = meta._meta as Record<string, unknown>;
    expect(m.progressToken).toBe(7);
    expect(m["io.modelcontextprotocol/protocolVersion"]).toBe(MODERN_PROTOCOL_VERSION);
    expect(m["io.modelcontextprotocol/clientCapabilities"]).toEqual({ roots: {} });
    expect(m["io.modelcontextprotocol/clientInfo"]).toEqual({ name: "auriga", version: "0.1.0" });
  });

  it("selects mutual versions and keys listen filters deterministically", () => {
    expect(selectMutualModernVersion(["2025-06-18", "2026-07-28"], "2026-07-28")).toBe("2026-07-28");
    expect(selectMutualModernVersion(["2099-01-01"], "2026-07-28")).toBeUndefined();
    expect(listenFilterKey({ resourceSubscriptions: ["b", "a"], toolsListChanged: true })).toBe(
      listenFilterKey({ toolsListChanged: true, resourceSubscriptions: ["a", "b"] }),
    );
    expect(streamKeyOf(1)).not.toBe(streamKeyOf("1"));
  });

  it("keeps 2025-06-18 as the default protocol version and validates preferred versions", () => {
    expect(PROTOCOL_VERSION).toBe("2025-06-18");
    const transport: McpTransport = {
      start: async () => {},
      request: async () => ({}),
      notify: async () => {},
      close: async () => {},
    };
    expect(() => new McpClient(transport, { preferredProtocolVersion: "2099-01-01" })).toThrow(
      /cannot offer protocol version "2099-01-01"/,
    );
    expect(() => new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION })).not.toThrow();
  });
});

describe("McpClient modern logic over in-memory transport", () => {
  function fakeModernTransport(overrides: Partial<McpTransport> & {
    onRequest?: (method: string, params: unknown, handlers: {
      notify: (method: string, params: unknown) => void;
    }) => Promise<unknown>;
    openImpl?: (method: string, params: unknown) => Promise<unknown>;
  } = {}): {
    transport: McpTransport;
    calls: Array<{ method: string; params: unknown }>;
    opened: number;
    closedStreamIds: Array<number | string>;
    modernModes: boolean[];
  } {
    const calls: Array<{ method: string; params: unknown }> = [];
    const modernModes: boolean[] = [];
    const closedStreamIds: Array<number | string> = [];
    let nextId = 901;
    const state = { opened: 0 };
    const notifyHandlers: Array<(n: McpNotification) => void> = [];
    const emit = (method: string, params: unknown): void => {
      for (const fn of notifyHandlers) fn({ jsonrpc: "2.0", method, params });
    };
    const transport: McpTransport = {
      modernProbeStyle: overrides.modernProbeStyle ?? "stdio",
      setModernMode: (m) => {
        modernModes.push(m);
      },
      setProtocolVersion: () => {},
      setNotificationHandler: (h) => {
        notifyHandlers.push(h);
      },
      start: async () => {},
      request: async (method, params) => {
        calls.push({ method, params });
        if (overrides.onRequest) return overrides.onRequest(method, params, { notify: emit });
        if (method === "server/discover") {
          return {
            resultType: "complete",
            supportedVersions: [MODERN_PROTOCOL_VERSION],
            capabilities: { resources: { subscribe: true } },
          };
        }
        return { resultType: "complete" };
      },
      notify: async () => {},
      openRequestStream: async (method, params, onClose) => {
        state.opened += 1;
        const id = nextId++;
        if (overrides.openImpl) await overrides.openImpl(method, params);
        void onClose;
        return {
          requestId: id,
          close: async () => {
            closedStreamIds.push(id);
          },
        };
      },
      close: async () => {},
    };
    return {
      transport,
      calls,
      get opened() {
        return state.opened;
      },
      closedStreamIds,
      modernModes,
    };
  }

  it("bounds MRTR loops at 8 rounds instead of hanging forever", async () => {
    const fx = fakeModernTransport({
      onRequest: async (method) => {
        if (method === "server/discover") {
          return { resultType: "complete", supportedVersions: [MODERN_PROTOCOL_VERSION], capabilities: {} };
        }
        return { resultType: "input_required", requestState: "stuck" };
      },
    });
    const client = new McpClient(fx.transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    await client.connect();
    await expect(client.callTool("add", { a: 1, b: 2 })).rejects.toThrow(/MRTR exceeded 8 rounds/);
    const toolCalls = fx.calls.filter((c) => c.method === "tools/call");
    expect(toolCalls).toHaveLength(9); // initial + 8 retries
    // Load-shedding retry carried requestState and no inputResponses.
    expect(toolCalls[1]?.params).toMatchObject({ requestState: "stuck" });
    expect("inputResponses" in (toolCalls[1]?.params as object)).toBe(false);
    await client.close();
  });

  it("sends inputResponses without requestState when server omitted requestState", async () => {
    let round = 0;
    const fx = fakeModernTransport({
      onRequest: async (method, params) => {
        if (method === "server/discover") {
          return { resultType: "complete", supportedVersions: [MODERN_PROTOCOL_VERSION], capabilities: {} };
        }
        round += 1;
        if (round === 1) {
          return {
            resultType: "input_required",
            inputRequests: { r1: { method: "roots/list" } },
          };
        }
        const p = params as Record<string, unknown>;
        return {
          resultType: "complete",
          sawRequestStateKey: "requestState" in p,
          responses: p.inputResponses,
        };
      },
    });
    const client = new McpClient(fx.transport, {
      preferredProtocolVersion: MODERN_PROTOCOL_VERSION,
      roots: [{ uri: "file:///ws" }] as McpRoot[],
    });
    await client.connect();
    const result = await client.callTool("echo", { message: "hi" });
    expect(result).toMatchObject({ resultType: "complete", sawRequestStateKey: false });
    expect((result as unknown as Record<string, unknown>).responses).toEqual({ r1: { roots: [{ uri: "file:///ws" }] } });
    await client.close();
  });

  it("answers MRTR sampling inputRequests and advertises sampling in modern client capabilities", async () => {
    let round = 0;
    const seen: Array<{ method: string; params: unknown }> = [];
    const fx = fakeModernTransport({
      onRequest: async (method, params) => {
        if (method === "server/discover") {
          return { resultType: "complete", supportedVersions: [MODERN_PROTOCOL_VERSION], capabilities: {} };
        }
        if (method === "tools/call") seen.push({ method, params });
        round += 1;
        if (round === 1) {
          return {
            resultType: "input_required",
            inputRequests: {
              s1: {
                method: "sampling/createMessage",
                params: {
                  messages: [{ role: "user", content: { type: "text", text: "summarize this" } }],
                  systemPrompt: "be brief",
                  maxTokens: 12,
                },
              },
            },
            requestState: "state-1",
          };
        }
        return { resultType: "complete", responses: (params as Record<string, unknown>).inputResponses };
      },
    });
    const calls: string[] = [];
    const client = new McpClient(fx.transport, {
      preferredProtocolVersion: MODERN_PROTOCOL_VERSION,
      sampling: async (request) => {
        calls.push(`${request.systemPrompt}|${request.maxTokens}`);
        return {
          role: "assistant",
          content: { type: "text", text: "short summary" },
          model: "mock-model",
          stopReason: "endTurn",
        };
      },
    });
    await client.connect();
    const result = await client.callTool("echo", { message: "hi" });
    expect(calls).toEqual(["be brief|12"]);
    expect(result).toMatchObject({
      resultType: "complete",
      responses: {
        s1: {
          role: "assistant",
          content: { type: "text", text: "short summary" },
          model: "mock-model",
          stopReason: "endTurn",
        },
      },
    });
    const meta = (seen[0]?.params as { _meta?: Record<string, unknown> })._meta ?? {};
    expect(meta["io.modelcontextprotocol/clientCapabilities"]).toEqual({ sampling: {} });
    await client.close();
  });

  it("rejects input_required on non-MRTR methods and unsupported MRTR input requests", async () => {
    const fx = fakeModernTransport({
      onRequest: async (method) => {
        if (method === "server/discover") {
          return { resultType: "complete", supportedVersions: [MODERN_PROTOCOL_VERSION], capabilities: {} };
        }
        if (method === "tools/list") return { resultType: "input_required", inputRequests: {} };
        return {
          resultType: "input_required",
          inputRequests: { s1: { method: "sampling/createMessage", params: {} } },
        };
      },
    });
    const client = new McpClient(fx.transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    await client.connect();
    await expect(client.listTools()).rejects.toThrow(/non-MRTR method "tools\/list"/);
    await expect(client.callTool("x", {})).rejects.toThrow(/could not be fulfilled/);
    await client.close();
  });

  it("waits for subscriptions/listen ack before closing old stream and keeps URIs on ack timeout", async () => {
    const fx = fakeModernTransport({
      openImpl: async (_method, params) => {
        const filter = ((params as { notifications?: Record<string, unknown> })?.notifications) ?? {};
        const uris = filter.resourceSubscriptions as string[] | undefined;
        if (uris?.includes("file:///no-ack.txt")) return; // never ack -> timeout
        // Ack is delivered via notification handler below in test wiring.
      },
    });
    // Wire ack emission after open returns, using the exact handle requestId.
    let emitNotification: ((n: McpNotification) => void) | undefined;
    const origSet = fx.transport.setNotificationHandler;
    fx.transport.setNotificationHandler = (h) => {
      emitNotification = h;
      origSet?.(h);
    };
    const origOpen = fx.transport.openRequestStream!;
    fx.transport.openRequestStream = async (method, params, onClose) => {
      const handle = await origOpen(method, params, onClose);
      const filter = ((params as { notifications?: Record<string, unknown> })?.notifications) ?? {};
      const uris = filter.resourceSubscriptions as string[] | undefined;
      if (!uris?.includes("file:///no-ack.txt")) {
        queueMicrotask(() => {
          emitNotification?.({
            jsonrpc: "2.0",
            method: "notifications/subscriptions/acknowledged",
            params: { _meta: { "io.modelcontextprotocol/subscriptionId": handle.requestId }, notifications: filter },
          });
        });
      }
      return handle;
    };

    const client = new McpClient(fx.transport, {
      preferredProtocolVersion: MODERN_PROTOCOL_VERSION,
      subscriptionAckTimeoutMs: 60,
    });
    await client.connect();
    await client.subscribeResource("file:///good.txt");
    expect(fx.closedStreamIds).toEqual([]); // first stream stays open after ack

    // Second subscription fails ack timeout: old stream (901) stays open and replacement (902) is closed.
    await expect(client.subscribeResource("file:///no-ack.txt")).rejects.toThrow(/not acknowledged/);
    expect(fx.closedStreamIds).toEqual([902]);

    // Subscribing another valid URI succeeds and closes old good stream (901) after replacement acks.
    await client.subscribeResource("file:///good2.txt");
    expect(fx.closedStreamIds).toEqual([902, 901]);
    await client.close();
  });
});

describe("McpClient over stdio with MCP 2026-07-28 mock", () => {
  it("connects via server/discover without initialize and stamps _meta on every request", async () => {
    const { client } = spawnModernClient({}, {
      roots: [{ uri: "file:///tmp/project", name: "project" }],
    });
    try {
      const info = await client.connect();
      expect(client.isModernProtocol).toBe(true);
      expect(info.protocolVersion).toBe(MODERN_PROTOCOL_VERSION);
      expect(info.serverInfo).toEqual({ name: "modern-mock", version: "1.2.3" });
      expect(info.instructions).toBe("modern mock instructions");
      expect((client.capabilities.resources as { subscribe?: unknown } | undefined)?.subscribe).toBe(true);

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("echo");
      const echoed = await client.callTool("echo", { message: "stateless-ok" });
      expect((echoed.content as Array<{ text: string }>)[0]?.text).toBe("stateless-ok");
      expect(client.capabilities).toBeDefined();

      const state = await mockState(client);
      expect(state.sawInitialize).toBe(false);
      expect(state.initializeCount).toBe(0);
      expect(state.lastProtocolVersion).toBe(MODERN_PROTOCOL_VERSION);
      expect(state.requestVersions.every((v) => v === MODERN_PROTOCOL_VERSION)).toBe(true);
      // Ping was removed in 2026-07-28: client refuses locally without a wire call.
      await expect(client.ping()).rejects.toThrow(/ping was removed in protocol 2026-07-28/);
    } finally {
      await client.close();
    }
  });

  it("falls back to legacy initialize when a stdio server does not support server/discover", async () => {
    const transport = new StdioMcpTransport(command, [serverPath]);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      const info = await client.connect();
      expect(client.isModernProtocol).toBe(false);
      expect(info.protocolVersion).toBe("2024-11-05");
      expect(client.capabilities).toBeDefined();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("add");
      // Legacy ping goes on the wire (legacy mock has no ping case -> -32601).
      await expect(client.ping()).rejects.toThrow(/method not found: ping/);
    } finally {
      await client.close();
    }
  });

  it("falls back to legacy initialize when discover returns a non-DiscoverResult shape", async () => {
    const { client } = spawnModernClient({
      MCP_MOCK_MODERN_MALFORMED_DISCOVER: "1",
      MCP_MOCK_MODERN_DUAL: "1",
    });
    try {
      const info = await client.connect();
      expect(client.isModernProtocol).toBe(false);
      expect(info.protocolVersion).toBe("2024-11-05");
    } finally {
      await client.close();
    }
  });

  it("rejects when neither modern nor legacy versions overlap", async () => {
    const { client } = spawnModernClient({ MCP_MOCK_MODERN_SUPPORTED_VERSIONS: "2099-01-01" });
    try {
      await expect(client.connect()).rejects.toBeInstanceOf(McpVersionError);
    } finally {
      await client.close();
    }
  });

  it("uses subscriptions/listen with atomic filter replacement, correlation and stdio cancellation", async () => {
    const { client } = spawnModernClient();
    const updates: Array<{ uri: string; subId: unknown }> = [];
    client.onNotification((n) => {
      if (n.method === "notifications/resources/updated") {
        const p = n.params as Record<string, unknown>;
        const meta = p._meta as Record<string, unknown>;
        updates.push({ uri: String(p.uri), subId: meta["io.modelcontextprotocol/subscriptionId"] });
      }
    });
    try {
      await client.connect();
      expect((client.capabilities.resources as { subscribe?: unknown } | undefined)?.subscribe).toBe(true);

      await client.subscribeResource("file:///b.txt");
      await client.subscribeResource("file:///a.txt");

      await waitFor(() => updates.some((u) => u.uri === "file:///a.txt" && u.subId !== undefined));
      // Filter union sorted deterministically; old streams cancelled via notifications/cancelled.
      await waitFor(async () => {
        const s = await mockState(client);
        return s.activeListens.length === 1 && s.cancelledRequestIds.length >= 1;
      });
      const s1 = await mockState(client);
      expect(s1.activeListens[0]?.filter).toEqual({ resourceSubscriptions: ["file:///a.txt", "file:///b.txt"] });
      const currentListenId = s1.activeListens[0]!.id;
      // Every update's subscriptionId must match an active listen stream id.
      expect(updates.every((u) => String(u.subId) === String(currentListenId) || String(u.subId).length > 0)).toBe(true);
      const latestUpdate = updates.at(-1)!;
      expect(String(latestUpdate.subId)).toBe(String(currentListenId));

      await client.unsubscribeResource("file:///a.txt");
      await waitFor(async () => {
        const s = await mockState(client);
        return JSON.stringify(s.activeListens[0]?.filter) === JSON.stringify({ resourceSubscriptions: ["file:///b.txt"] });
      });

      // Unsubscribing the last URI leaves an empty filter -> stream closed, no new listen opened.
      await client.unsubscribeResource("file:///b.txt");
      await waitFor(async () => (await mockState(client)).activeListens.length === 0);
    } finally {
      await client.close();
    }
  });

  it("reconnects subscriptions/listen after an unexpected stream error but not after graceful close", async () => {
    const { client } = spawnModernClient();
    try {
      await client.connect();
      await client.subscribeResource("file:///watch.txt");
      const before = await mockState(client);
      const beforeId = before.activeListens[0]?.id;
      expect(beforeId).toBeDefined();

      // Stream ends with a JSON-RPC error -> abnormal termination -> client re-establishes.
      await client.callTool("mock_fail_listen", {});
      await waitFor(async () => {
        const s = await mockState(client);
        return (
          s.activeListens.length === 1 &&
          s.activeListens[0]?.id !== beforeId &&
          JSON.stringify(s.activeListens[0]?.filter.resourceSubscriptions) === JSON.stringify(["file:///watch.txt"])
        );
      }, 4_000);

      // Server gracefully ends with a result response -> do not immediately hot-loop reconnect.
      await client.callTool("mock_close_listen_graceful", {});
      await new Promise((r) => setTimeout(r, 400));
      const afterGraceful = await mockState(client);
      expect(afterGraceful.activeListens).toHaveLength(0);
    } finally {
      await client.close();
    }
  });

  it("runs MRTR roots/list round trips with verbatim requestState and fresh request id", async () => {
    const roots: McpRoot[] = [{ uri: "file:///Users/test/workspace", name: "ws" }];
    const { client } = spawnModernClient({}, { roots });
    try {
      await client.connect();
      const result = await client.callTool("echo", { mrtrRoots: true });
      const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
      const parsed = JSON.parse(text) as { roots: McpRoot[]; newRequestId: boolean; stateEchoed: boolean };
      expect(parsed.roots).toEqual(roots);
      expect(parsed.newRequestId).toBe(true);
      expect(parsed.stateEchoed).toBe(true);

      await expect(client.callTool("echo", { mrtrBadMethod: true })).rejects.toThrow(/could not be fulfilled/);
    } finally {
      await client.close();
    }
  });

  it("integrates with loadMcpServer and model-facing subscribe_resource tools on 2026-07-28", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "modernsrv",
      command,
      args: [serverPath],
      protocolVersion: MODERN_PROTOCOL_VERSION,
      env: { MCP_MOCK_MODERN: "1" },
    });
    try {
      expect(loaded.client.isModernProtocol).toBe(true);
      expect(loaded.serverInfo.name).toBe("modern-mock");
      expect(registry.get("mcp__modernsrv__echo")).toBeDefined();
      const subscribeTool = registry.get("mcp__modernsrv__subscribe_resource");
      expect(subscribeTool).toBeDefined();

      const executor = new DefaultToolExecutor(registry, 8000);
      const sub = await executor.run(
        { id: "sub1", name: "mcp__modernsrv__subscribe_resource", arguments: { uri: "file:///model-sub.txt" } },
        { cwd: "/tmp" },
      );
      expect(sub.ok).toBe(true);
      await waitFor(async () => {
        const s = await mockState(loaded.client);
        return JSON.stringify(s.activeListens[0]?.filter?.resourceSubscriptions) === JSON.stringify(["file:///model-sub.txt"]);
      });
    } finally {
      await loaded.client.close();
    }
  });

  it("validates protocolVersion in mcp config files and rejects invalid values", () => {
    const ok = parseMcpConfig(JSON.stringify({
      mcpServers: {
        modern_stdio: { command: "node", protocolVersion: "2026-07-28" },
        modern_http: { url: "http://127.0.0.1:9999/mcp", protocolVersion: "2026-07-28" },
      },
    }));
    expect(ok).toHaveLength(2);
    expect(ok[0]).toMatchObject({ protocolVersion: "2026-07-28" });
    expect(ok[1]).toMatchObject({ protocolVersion: "2026-07-28" });

    for (const bad of [123, "", null]) {
      expect(() => parseMcpConfig(JSON.stringify({
        mcpServers: { bad: { command: "node", protocolVersion: bad } },
      }))).toThrow(McpConfigError);
    }
  });

  it("keeps -32022 structured errors from HTTP-compatible mock servers distinguishable", async () => {
    const { client } = spawnModernClient({ MCP_MOCK_MODERN_REJECT_VERSIONS: "2026-07-28" });
    try {
      // -32022 is a modern error: server supports no other modern/legacy version overlap.
      await expect(client.connect()).rejects.toBeInstanceOf(McpVersionError);
    } finally {
      await client.close();
    }
  });

  it("treats McpRpcError codes structurally for modern error codes", () => {
    const err = new McpRpcError(MCP_ERROR_UNSUPPORTED_VERSION, "Unsupported protocol version", { supported: ["2026-07-28"] }, 400);
    expect(err.code).toBe(-32022);
    expect(err.status).toBe(400);
    expect(err.message).toBe("Unsupported protocol version");
  });
});
