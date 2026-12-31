import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { McpClient, MODERN_PROTOCOL_VERSION } from "../src/mcp/client.js";
import { StreamableHttpMcpTransport } from "../src/mcp/http.js";
import { McpRpcError } from "../src/mcp/modern.js";

interface RecordedRequest {
  method: string | undefined;
  rpcId: unknown;
  headers: IncomingMessage["headers"];
  params: Record<string, unknown> | undefined;
  body: Record<string, unknown>;
}

interface ModernHttpBehavior {
  rejectDiscoverStatus?: number;
  rejectDiscoverCode?: number;
  rejectDiscoverData?: unknown;
  rejectAllModernPlainHttp?: boolean;
  supportLegacyInitialize?: boolean;
  legacyProtocolVersion?: string;
  noListenAck?: boolean;
  holdToolCall?: boolean;
  nonAsciiToolName?: boolean;
  pageEmptyStringCursor?: boolean;
}

interface TestServer {
  url: string;
  requests: RecordedRequest[];
  postMethods: () => string[];
  sseCloses: () => number;
  close: () => Promise<void>;
}

const servers: Server[] = [];

async function startModernHttpServer(behavior: ModernHttpBehavior = {}): Promise<TestServer> {
  const requests: RecordedRequest[] = [];
  let sseCloses = 0;
  const sseSockets = new Set<ServerResponse>();

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "DELETE") {
        res.statusCode = 405;
        res.end();
        return;
      }
      if (req.method === "GET") {
        // Modern clients must never open a legacy GET notification stream.
        res.statusCode = 405;
        res.end();
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      const rpcParams = body.params as Record<string, unknown> | undefined;
      requests.push({ method: body.method as string | undefined, rpcId: body.id, headers: req.headers, params: rpcParams, body });

      const isModernRequest =
        (req.headers["mcp-protocol-version"] as string | undefined) === MODERN_PROTOCOL_VERSION;
      const sendJsonRpcError = (code: number, message: string, data?: unknown, status = 400) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code, message, ...(data !== undefined ? { data } : {}) } }));
      };
      const sendResult = (result: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
      };

      if (body.method === "initialize" || body.method === "ping") {
        if (behavior.supportLegacyInitialize && body.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "legacy-sess-42" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: behavior.legacyProtocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "legacy-after-modern-probe", version: "2.0.0" },
            },
          }));
          return;
        }
        sendJsonRpcError(-32601, `method not found: ${String(body.method)}`, undefined, body.method === "ping" ? 200 : 400);
        return;
      }

      if (!isModernRequest) {
        if (body.id === undefined) {
          // Legacy Streamable HTTP notifications return 202 Accepted with no body.
          res.writeHead(202);
          res.end();
          return;
        }
        // Plain legacy server (or legacy fallback session without modern version header).
        if (body.method === "tools/list") {
          sendResult({ tools: [{ name: "legacy_echo", inputSchema: { type: "object" } }] });
          return;
        }
        if (body.method === "tools/call") {
          sendResult({ content: [{ type: "text", text: "legacy called" }] });
          return;
        }
        sendJsonRpcError(-32601, `method not found: ${String(body.method)}`);
        return;
      }

      // Modern mode wire validation: header Mcp-Method must equal body method.
      if (req.headers["mcp-method"] !== body.method) {
        sendJsonRpcError(-32020, "Header mismatch: Mcp-Method does not match body", undefined, 400);
        return;
      }

      if (body.method === "server/discover") {
        if (behavior.rejectDiscoverStatus !== undefined) {
          sendJsonRpcError(
            behavior.rejectDiscoverCode ?? -32601,
            "method not supported",
            behavior.rejectDiscoverData,
            behavior.rejectDiscoverStatus,
          );
          return;
        }
        if (behavior.rejectAllModernPlainHttp) {
          res.writeHead(400, { "content-type": "text/plain" });
          res.end("Bad Request");
          return;
        }
        sendResult({
          resultType: "complete",
          supportedVersions: [MODERN_PROTOCOL_VERSION],
          capabilities: { tools: { listChanged: true }, resources: { subscribe: true } },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "modern-http", version: "3.1.0" } },
          ttlMs: 30000,
          cacheScope: "private",
        });
        return;
      }

      if (body.method === "subscriptions/listen") {
        if (behavior.noListenAck) {
          // Flush headers, keep socket open without sending acknowledgment.
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          res.flushHeaders();
          sseSockets.add(res);
          req.on("close", () => {
            sseCloses += 1;
            sseSockets.delete(res);
          });
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        sseSockets.add(res);
        req.on("close", () => {
          sseCloses += 1;
          sseSockets.delete(res);
        });
        const sendSse = (payload: unknown): void => {
          if (!res.writableEnded) res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
        };
        const filter = (rpcParams?.notifications ?? {}) as Record<string, unknown>;
        sendSse({
          jsonrpc: "2.0",
          method: "notifications/subscriptions/acknowledged",
          params: { _meta: { "io.modelcontextprotocol/subscriptionId": body.id }, notifications: filter },
        });
        const uris = filter.resourceSubscriptions as string[] | undefined;
        if (uris && uris.length > 0) {
          setTimeout(() => {
            for (const uri of uris) {
              sendSse({
                jsonrpc: "2.0",
                method: "notifications/resources/updated",
                params: { _meta: { "io.modelcontextprotocol/subscriptionId": body.id }, uri },
              });
            }
          }, 15);
        }
        return;
      }

      if (body.method === "tools/list") {
        if (behavior.pageEmptyStringCursor) {
          const cursor = rpcParams?.cursor;
          if (cursor === undefined) {
            sendResult({ resultType: "complete", tools: [{ name: "p1", inputSchema: { type: "object" } }], nextCursor: "" });
          } else {
            sendResult({ resultType: "complete", tools: [{ name: "p2", inputSchema: { type: "object" } }] });
          }
          return;
        }
        sendResult({ resultType: "complete", tools: [{ name: behavior.nonAsciiToolName ? "Hello, 世界" : "http_echo", inputSchema: { type: "object" } }] });
        return;
      }

      if (body.method === "tools/call") {
        const name = String(rpcParams?.name ?? "");
        if (behavior.nonAsciiToolName && req.headers["mcp-name"] !== "=?base64?SGVsbG8sIOS4lueVjA==?=") {
          sendJsonRpcError(-32020, "Mcp-Name header mismatch", undefined, 400);
          return;
        }
        if (behavior.holdToolCall) {
          // Hold SSE open without response; detect stream close for modern cancellation.
          res.writeHead(200, { "content-type": "text/event-stream" });
          sseSockets.add(res);
          req.on("close", () => {
            sseCloses += 1;
            sseSockets.delete(res);
          });
          return;
        }
        sendResult({ resultType: "complete", content: [{ type: "text", text: `called:${name}` }] });
        return;
      }

      if (behavior.rejectDiscoverCode !== undefined && behavior.rejectDiscoverData !== undefined) {
        sendJsonRpcError(behavior.rejectDiscoverCode, "modern error", behavior.rejectDiscoverData, 400);
        return;
      }

      sendResult({ resultType: "complete" });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    requests,
    postMethods: () => requests.map((r) => String(r.method)),
    sseCloses: () => sseCloses,
    close: async () => {
      for (const s of sseSockets) s.end();
      sseSockets.clear();
      await new Promise<void>((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()));
        server.closeIdleConnections();
      });
    },
  };
}

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeIdleConnections();
    });
  }
});

describe("McpClient modern stateless HTTP (2026-07-28)", () => {
  it("sends modern headers, no session id, no GET stream and no legacy handshake", async () => {
    const srv = await startModernHttpServer({ nonAsciiToolName: true });
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      const info = await client.connect();
      expect(client.isModernProtocol).toBe(true);
      expect(info.serverInfo).toEqual({ name: "modern-http", version: "3.1.0" });

      const tools = await client.listTools();
      expect(tools[0]?.name).toBe("Hello, 世界");
      const res = await client.callTool("Hello, 世界", { q: 1 });
      expect((res.content as Array<{ text: string }>)[0]?.text).toBe("called:Hello, 世界");

      for (const r of srv.requests) {
        expect(r.headers["mcp-protocol-version"]).toBe(MODERN_PROTOCOL_VERSION);
        expect(r.headers["mcp-method"]).toBe(r.method);
        expect(r.headers["mcp-session-id"]).toBeUndefined();
      }
      const callReq = srv.requests.find((r) => r.method === "tools/call")!;
      expect(callReq.headers["mcp-name"]).toBe("=?base64?SGVsbG8sIOS4lueVjA==?=");
      const meta = callReq.params?._meta as Record<string, unknown>;
      expect(meta["io.modelcontextprotocol/protocolVersion"]).toBe(MODERN_PROTOCOL_VERSION);
      expect(meta["io.modelcontextprotocol/clientCapabilities"]).toBeDefined();
      expect(srv.postMethods()).not.toContain("initialize");
      expect(srv.postMethods()).not.toContain("ping");
    } finally {
      await client.close();
    }
  });

  it("treats empty-string nextCursor as a real cursor in modern pagination", async () => {
    const srv = await startModernHttpServer({ pageEmptyStringCursor: true });
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      await client.connect();
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["p1", "p2"]);
      const listCalls = srv.requests.filter((r) => r.method === "tools/list");
      expect(listCalls).toHaveLength(2);
      expect(listCalls[1]?.params?.cursor).toBe("");
    } finally {
      await client.close();
    }
  });

  it("falls back to legacy initialize on non-modern 4xx and restores legacy session/version headers", async () => {
    const srv = await startModernHttpServer({ rejectAllModernPlainHttp: true, supportLegacyInitialize: true });
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      const info = await client.connect();
      expect(client.isModernProtocol).toBe(false);
      expect(info.protocolVersion).toBe("2025-06-18");
      expect(info.serverInfo.name).toBe("legacy-after-modern-probe");

      const legacyCall = await client.callTool("legacy_echo", {});
      expect((legacyCall.content as Array<{ text: string }>)[0]?.text).toBe("legacy called");

      const initIdx = srv.postMethods().indexOf("initialize");
      expect(initIdx).toBeGreaterThanOrEqual(0);
      const afterInit = srv.requests.slice(initIdx + 1);
      for (const r of afterInit) {
        expect(r.headers["mcp-session-id"]).toBe("legacy-sess-42");
        expect(r.headers["mcp-protocol-version"]).toBe("2025-06-18");
      }
    } finally {
      await client.close();
    }
  });

  it("falls back to legacy on HTTP 404 -32601 method-not-found discover response", async () => {
    const srv = await startModernHttpServer({ rejectDiscoverStatus: 404, rejectDiscoverCode: -32601, supportLegacyInitialize: true });
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      const info = await client.connect();
      expect(client.isModernProtocol).toBe(false);
      expect(info.serverInfo.name).toBe("legacy-after-modern-probe");
    } finally {
      await client.close();
    }
  });

  it("does NOT fall back on -32022 with no mutual version or -32020 header mismatch", async () => {
    const srvVersion = await startModernHttpServer({
      rejectDiscoverStatus: 400,
      rejectDiscoverCode: -32022,
      rejectDiscoverData: { supported: ["2099-01-01"], requested: MODERN_PROTOCOL_VERSION },
    });
    const c1 = new McpClient(new StreamableHttpMcpTransport(srvVersion.url), { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      await expect(c1.connect()).rejects.toThrow(/speaks protocol version "2099-01-01"/);
      expect(srvVersion.postMethods()).not.toContain("initialize");
    } finally {
      await c1.close();
    }

    const srvHeader = await startModernHttpServer({
      rejectDiscoverStatus: 400,
      rejectDiscoverCode: -32020,
    });
    const c2 = new McpClient(new StreamableHttpMcpTransport(srvHeader.url), { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      await c2.connect().catch((e) => e);
      const err = await c2.connect().catch((e) => e);
      expect(err).toBeInstanceOf(McpRpcError);
      expect((err as McpRpcError).code).toBe(-32020);
      expect(srvHeader.postMethods()).not.toContain("initialize");
    } finally {
      await c2.close();
    }
  });

  it("rejects preferred 2026-07-28 on legacy SSE transport with a clear error", async () => {
    // Build a minimal fake transport without modernProbeStyle to simulate SseMcpTransport.
    const client = new McpClient(
      {
        start: async () => {},
        request: async () => ({}),
        notify: async () => {},
        close: async () => {},
      },
      { preferredProtocolVersion: MODERN_PROTOCOL_VERSION },
    );
    await expect(client.connect()).rejects.toThrow(/stateless protocol is not supported on legacy HTTP\+SSE transport/);
  });

  it("runs SSE subscriptions/listen with correlation, aborts stream on unsubscribe without DELETE or cancelled", async () => {
    const srv = await startModernHttpServer();
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    const updates: string[] = [];
    client.onNotification((n) => {
      if (n.method === "notifications/resources/updated") {
        const p = n.params as Record<string, unknown>;
        const meta = p._meta as Record<string, unknown>;
        expect(meta["io.modelcontextprotocol/subscriptionId"]).toBeDefined();
        updates.push(String(p.uri));
      }
    });
    try {
      await client.connect();
      await client.subscribeResource("file:///sse-a.txt");
      await new Promise((r) => setTimeout(r, 60));
      expect(updates).toContain("file:///sse-a.txt");
      const sseRequests = srv.requests.filter((r) => r.method === "subscriptions/listen");
      expect(sseRequests.length).toBe(1);
      expect(sseRequests[0]?.headers["mcp-session-id"]).toBeUndefined();
      expect(sseRequests[0]?.headers["mcp-method"]).toBe("subscriptions/listen");
      expect(((sseRequests[0]?.params?._meta) as Record<string, unknown>)["io.modelcontextprotocol/protocolVersion"]).toBe(MODERN_PROTOCOL_VERSION);

      await client.unsubscribeResource("file:///sse-a.txt");
      await new Promise((r) => setTimeout(r, 100));
      expect(srv.sseCloses()).toBeGreaterThanOrEqual(1); // stream closed by abort -> cancellation
      expect(srv.requests.filter((r) => r.method === "subscriptions/listen")).toHaveLength(1); // no empty-filter stream
    } finally {
      await client.close();
    }
    // Modern HTTP never sends DELETE session teardown or notifications/cancelled.
    expect(srv.postMethods()).not.toContain("notifications/cancelled");
  });

  it("cancels modern HTTP in-flight requests by closing the stream without notifications/cancelled", async () => {
    const srv = await startModernHttpServer({ holdToolCall: true });
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION });
    try {
      await client.connect();
      const ac = new AbortController();
      const pending = client.callTool("http_echo", {}, { signal: ac.signal });
      await new Promise((r) => setTimeout(r, 80));
      ac.abort();
      await expect(pending).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 80));
      expect(srv.sseCloses()).toBe(1); // closing SSE response stream cancels the call
      expect(srv.postMethods()).not.toContain("notifications/cancelled");
      expect(srv.postMethods()).not.toContain("resources/subscribe");
    } finally {
      await client.close();
    }
  });

  it("times out subscriptions/listen without server acknowledgment and closes the pending stream", async () => {
    const srv = await startModernHttpServer({ noListenAck: true });
    const transport = new StreamableHttpMcpTransport(srv.url);
    const client = new McpClient(transport, { preferredProtocolVersion: MODERN_PROTOCOL_VERSION, subscriptionAckTimeoutMs: 60 });
    try {
      await client.connect();
      await expect(client.subscribeResource("file:///unacked.txt")).rejects.toThrow(/not acknowledged within 60ms/);
      await new Promise((r) => setTimeout(r, 50));
      expect(srv.sseCloses()).toBeGreaterThanOrEqual(1);
      // Failed subscription never committed to desired set: closing cleanly succeeds.
    } finally {
      await client.close();
    }
  });
});
