import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { Socket } from "node:net";
import { McpClient } from "../src/mcp/client.js";
import type { McpNotification } from "../src/mcp/types.js";
import { SseMcpTransport, sseReconnectDelay } from "../src/mcp/sse.js";
import { loadMcpServer } from "../src/mcp/load.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { MapPluginHost } from "../src/plugin/host.js";

interface SeenRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

interface ServerOptions {
  crlf?: boolean;
  failStatus?: number;
  omitEndpoint?: boolean;
  dropMethod?: string;
  endStreamOnDrop?: boolean;
  protocolVersion?: string;
  notifyOnSubscribe?: boolean;
  serverRequestOnSubscribe?: boolean;
  callDelayMs?: number;
}

interface ServerHandle {
  url: string;
  seen: SeenRequest[];
  pushMessage: (message: unknown) => void;
  close: () => Promise<void>;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function replyFor(
  message: { id: number; method?: string; params?: unknown },
  protocolVersion = "2024-11-05",
): unknown {
  const params = message.params as
    | { name?: string; arguments?: { message?: string }; uri?: string }
    | undefined;
  switch (message.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion,
          capabilities: { resources: {}, prompts: {} },
          serverInfo: { name: "legacy", version: "1.0.0" },
        },
      };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: {} } }] },
      };
    case "tools/call":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [{ type: "text", text: params?.arguments?.message ?? "ok" }],
        },
      };
    case "resources/list":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { resources: [{ uri: "file:///r", name: "r" }] },
      };
    case "resources/read":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { contents: [{ uri: params?.uri, text: "body" }] },
      };
    case "resources/subscribe":
    case "resources/unsubscribe":
      return { jsonrpc: "2.0", id: message.id, result: {} };
    case "prompts/list":
      return { jsonrpc: "2.0", id: message.id, result: { prompts: [{ name: "p", description: "pd" }] } };
    case "prompts/get":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { messages: [{ role: "user", content: { type: "text", text: "rendered" } }] },
      };
    default:
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `no such method ${String(message.method)}` },
      };
  }
}

async function startLegacyServer(options: ServerOptions = {}): Promise<ServerHandle> {
  const seen: SeenRequest[] = [];
  let stream: ServerResponse | undefined;
  const sockets = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as { id?: number; method?: string; params?: unknown }) : undefined;
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers as Record<string, string | string[] | undefined>,
        body,
      });

      if (req.method === "GET" && req.url?.startsWith("/sse")) {
        if (options.failStatus !== undefined) {
          res.writeHead(options.failStatus, { "content-type": "text/plain" });
          res.end("boom");
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        stream = res;
        if (options.omitEndpoint) return;
        const sep = options.crlf ? "\r\n" : "\n";
        const frame = `event: endpoint${sep}data: /messages?sessionId=abc${sep}${sep}`;
        // Split mid-line so the incremental parser has to handle chunk boundaries.
        res.write(frame.slice(0, 12));
        setTimeout(() => {
          if (!res.writableEnded) res.write(frame.slice(12));
        }, 5);
        return;
      }

      if (req.method === "POST" && req.url?.startsWith("/messages")) {
        res.writeHead(202);
        res.end();
        if (options.notifyOnSubscribe && body?.method === "resources/subscribe") {
          const uri = String((body.params as { uri?: unknown } | undefined)?.uri ?? "");
          const note = {
            jsonrpc: "2.0",
            method: "notifications/resources/updated",
            params: { uri },
          };
          setTimeout(() => {
            if (!stream || stream.writableEnded) return;
            stream.write(`event: message\ndata: ${JSON.stringify(note)}\n\n`);
          }, 1);
        }
        if (options.serverRequestOnSubscribe && body?.method === "resources/subscribe") {
          const request = { jsonrpc: "2.0", id: "srv-1", method: "ping" };
          setTimeout(() => {
            if (!stream || stream.writableEnded) return;
            stream.write(`event: message\ndata: ${JSON.stringify(request)}\n\n`);
          }, 1);
        }
        if (body && body.id !== undefined && body.method !== options.dropMethod) {
          const payload = replyFor(
            body as { id: number; method?: string; params?: unknown },
            options.protocolVersion,
          );
          const frame = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
          const delay = body.method === "tools/call" ? (options.callDelayMs ?? 2) : 2;
          setTimeout(() => {
            if (!stream || stream.writableEnded) return;
            const halfway = Math.floor(frame.length / 2);
            stream.write(frame.slice(0, halfway));
            setTimeout(() => {
              if (!stream || stream.writableEnded) return;
              stream.write(frame.slice(halfway));
            }, 2);
          }, delay);
        } else if (body?.method === options.dropMethod && options.endStreamOnDrop) {
          setTimeout(() => {
            if (stream && !stream.writableEnded) stream.end();
          }, 5);
        }
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${String(port)}/sse`,
    seen,
    pushMessage: (message: unknown) => {
      if (!stream || stream.writableEnded) return;
      stream.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface ReconnectHandle {
  url: string;
  seen: SeenRequest[];
  lastEventIds: string[];
  drop: () => void;
  sendEndpoint: () => void;
  releaseReplies: () => void;
  failNextGet: () => void;
  waitForGet: (count: number) => Promise<void>;
  waitForPost: (count: number) => Promise<void>;
  getCount: () => number;
  close: () => Promise<void>;
}

/**
 * A legacy SSE server that gives a test control over when the endpoint is
 * announced and when the stream drops, so reconnection can be exercised
 * deterministically. The endpoint is never announced automatically; a test
 * calls `sendEndpoint()` after the GET it wants to complete.
 */
async function startReconnectServer(options: { autoReply?: boolean; retryMs?: number } = {}): Promise<ReconnectHandle> {
  const seen: SeenRequest[] = [];
  const lastEventIds: string[] = [];
  let stream: ServerResponse | undefined;
  let getCount = 0;
  let failNextGets = 0;
  let postCount = 0;
  let eventId = 0;
  const heldReplies: { id: number; method?: string; params?: unknown }[] = [];
  const sockets = new Set<Socket>();
  const getWaiters: { count: number; resolve: () => void }[] = [];
  const postWaiters: { count: number; resolve: () => void }[] = [];

  const sendReply = (message: { id: number; method?: string; params?: unknown }): void => {
    const payload = replyFor(message);
    setTimeout(() => {
      if (!stream || stream.writableEnded) return;
      stream.write(`id: ${String(++eventId)}\nevent: message\ndata: ${JSON.stringify(payload)}\n\n`);
    }, 2);
  };

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as { id?: number; method?: string; params?: unknown }) : undefined;
      seen.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers as Record<string, string | string[] | undefined>,
        body,
      });

      if (req.method === "GET" && req.url?.startsWith("/sse")) {
        getCount += 1;
        lastEventIds.push(
          typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : "",
        );
        if (failNextGets > 0) {
          failNextGets -= 1;
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("boom");
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        stream = res;
        for (const waiter of getWaiters.splice(0)) {
          if (waiter.count <= getCount) waiter.resolve();
        }
        return;
      }

      if (req.method === "POST" && req.url?.startsWith("/messages")) {
        res.writeHead(202);
        res.end();
        postCount += 1;
        for (const waiter of postWaiters.splice(0)) {
          if (waiter.count <= postCount) waiter.resolve();
        }
        if (body && body.id !== undefined) {
          const message = { ...body, id: body.id };
          if (options.autoReply === false) heldReplies.push(message);
          else sendReply(message);
        }
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${String(port)}/sse`,
    seen,
    lastEventIds,
    drop: () => {
      if (stream && !stream.writableEnded) stream.end();
    },
    sendEndpoint: () => {
      if (stream && !stream.writableEnded) {
        const retry = options.retryMs !== undefined ? `retry: ${String(options.retryMs)}\n` : "";
        stream.write(
          `${retry}id: ${String(++eventId)}\nevent: endpoint\ndata: /messages?sessionId=s1\n\n`,
        );
      }
    },
    releaseReplies: () => {
      for (const message of heldReplies.splice(0)) sendReply(message);
    },
    failNextGet: () => {
      failNextGets += 1;
    },
    waitForGet: (count: number) =>
      new Promise<void>((resolve) => {
        if (getCount >= count) {
          resolve();
          return;
        }
        getWaiters.push({ count, resolve });
      }),
    waitForPost: (count: number) =>
      new Promise<void>((resolve) => {
        if (postCount >= count) {
          resolve();
          return;
        }
        postWaiters.push({ count, resolve });
      }),
    getCount: () => getCount,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let handle: ServerHandle | undefined;
let reconnect: ReconnectHandle | undefined;

afterEach(async () => {
  await handle?.close();
  await reconnect?.close();
  handle = undefined;
  reconnect = undefined;
});

describe("SseMcpTransport", () => {
  it("accepts 2025-06-18 and sends MCP-Protocol-Version on later legacy SSE POSTs", async () => {
    handle = await startLegacyServer({ protocolVersion: "2025-06-18" });
    const client = new McpClient(new SseMcpTransport(handle.url));
    try {
      const init = await client.connect();
      expect(init.protocolVersion).toBe("2025-06-18");
      const initialize = handle.seen.find(
        (entry) => entry.method === "POST" && (entry.body as { method?: string })?.method === "initialize",
      );
      expect(initialize?.headers["mcp-protocol-version"]).toBeUndefined();

      await client.listTools();
      const list = handle.seen.find(
        (entry) => entry.method === "POST" && (entry.body as { method?: string })?.method === "tools/list",
      );
      expect(list?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    } finally {
      await client.close();
    }
  });

  it("speaks initialize/tools/resources/prompts over a legacy SSE stream", async () => {
    handle = await startLegacyServer({ crlf: true });
    const client = new McpClient(new SseMcpTransport(handle.url, { Authorization: "Bearer tok" }));
    try {
      const init = await client.connect();
      expect(init.serverInfo.name).toBe("legacy");
      expect(init.protocolVersion).toBe("2024-11-05");

      const tools = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["echo"]);
      const call = await client.callTool("echo", { message: "hi" });
      expect(call.content[0]?.text).toBe("hi");

      const resources = await client.listResources();
      expect(resources[0]?.uri).toBe("file:///r");
      const contents = await client.readResource("file:///r");
      expect(contents[0]?.text).toBe("body");

      const prompts = await client.listPrompts();
      expect(prompts[0]?.name).toBe("p");
      const rendered = await client.getPrompt("p");
      expect((rendered.messages[0]?.content as { text?: string } | undefined)?.text).toBe("rendered");

      const get = handle.seen.find((entry) => entry.method === "GET");
      expect(get?.headers["accept"]).toContain("text/event-stream");
      expect(get?.headers["authorization"]).toBe("Bearer tok");
      const posts = handle.seen.filter((entry) => entry.method === "POST");
      expect(posts.length).toBeGreaterThanOrEqual(7);
      expect(posts.every((entry) => entry.url === "/messages?sessionId=abc")).toBe(true);
      expect(posts.every((entry) => entry.headers["authorization"] === "Bearer tok")).toBe(true);
      const initialize = posts.find((entry) => (entry.body as { method?: string }).method === "initialize");
      expect(initialize?.headers["content-type"]).toContain("application/json");
      expect(
        (initialize?.body as { params?: { protocolVersion?: string } })?.params?.protocolVersion,
      ).toBe("2024-11-05");
      expect(posts.every((entry) => entry.headers["mcp-protocol-version"] === undefined)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("delivers legacy SSE resource notifications to client listeners", async () => {
    handle = await startLegacyServer({ notifyOnSubscribe: true });
    const client = new McpClient(new SseMcpTransport(handle.url));
    try {
      await client.connect();
      const received = new Promise<McpNotification>((resolve) => {
        client.onNotification(resolve);
      });
      await client.subscribeResource("file:///r");
      const notification = await received;
      expect(notification.method).toBe("notifications/resources/updated");
      expect(notification.params).toEqual({ uri: "file:///r" });
    } finally {
      await client.close();
    }
  });

  it("answers server-initiated ping requests on a legacy SSE stream", async () => {
    handle = await startLegacyServer({ serverRequestOnSubscribe: true });
    const client = new McpClient(new SseMcpTransport(handle.url));
    try {
      await client.connect();
      await client.subscribeResource("file:///r");
      await waitUntil(() =>
        handle!.seen.some(
          (entry) =>
            entry.method === "POST" &&
            (entry.body as { id?: unknown; result?: unknown } | undefined)?.id === "srv-1",
        ),
      );
      const reply = handle.seen.find(
        (entry) =>
          entry.method === "POST" &&
          (entry.body as { id?: unknown; result?: unknown } | undefined)?.id === "srv-1",
      )?.body as { jsonrpc?: string; id?: string; result?: unknown; error?: unknown };
      expect(reply).toMatchObject({ jsonrpc: "2.0", id: "srv-1", result: {} });
      expect(reply.error).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("aborts a server request on notifications/cancelled and suppresses its response", async () => {
    handle = await startLegacyServer();
    const client = new McpClient(new SseMcpTransport(handle.url));
    let aborted = false;
    client.setRequestHandler(async (_request, context) => {
      await new Promise<void>((resolve) => {
        if (context.signal.aborted) resolve();
        else {
          context.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        }
      });
      return { result: { ok: true } };
    });
    try {
      await client.connect();
      await client.listTools();
      handle.pushMessage({ jsonrpc: "2.0", id: "srv-cancel", method: "sampling/createMessage" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      handle.pushMessage({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "srv-cancel", reason: "server cancelled" },
      });
      await waitUntil(() => aborted);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(
        handle.seen.some(
          (entry) =>
            entry.method === "POST" &&
            (entry.body as { id?: unknown } | undefined)?.id === "srv-cancel",
        ),
      ).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("loads legacy SSE tools, resources and prompts into a host", async () => {
    handle = await startLegacyServer();
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "legacy",
      url: handle.url,
      headers: { Authorization: "Bearer tok" },
      transport: "sse",
    });
    try {
      expect(loaded.serverInfo.name).toBe("legacy");
      expect(loaded.toolCount).toBe(6); // 1 tool + 3 resource tools + 2 prompt tools
      expect(registry.get("mcp__legacy__echo")).toBeDefined();
      expect(registry.get("mcp__legacy__list_resources")).toBeDefined();
      expect(registry.get("mcp__legacy__list_resource_templates")).toBeDefined();
      expect(registry.get("mcp__legacy__get_prompt")).toBeDefined();
    } finally {
      await loaded.client.close();
    }
  });

  it("rejects a non-2xx SSE handshake and redacts header secrets", async () => {
    handle = await startLegacyServer({ failStatus: 500 });
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const failure = await loadMcpServer(host, {
      name: "legacy",
      url: handle.url,
      headers: { Authorization: "Bearer super-secret-header-value" },
      transport: "sse",
    }).then(
      () => undefined,
      (err: unknown) => err as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toMatch(/status 500/);
    expect(failure?.message).not.toContain("super-secret-header-value");
  });

  it("reconnects a dropped stream with Last-Event-ID and resumes requests", async () => {
    reconnect = await startReconnectServer();
    const transport = new SseMcpTransport(reconnect.url, {}, { reconnectDelayMs: 10 });
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      reconnect.drop();
      await reconnect.waitForGet(2);
      expect(reconnect.lastEventIds[1]).toBe("1");
      reconnect.sendEndpoint();

      const result = (await transport.request("tools/list")) as { tools: { name: string }[] };
      expect(result.tools.map((tool) => tool.name)).toEqual(["echo"]);
    } finally {
      await transport.close();
    }
  });

  it("queues a request issued while reconnecting and posts it after the endpoint returns", async () => {
    reconnect = await startReconnectServer();
    const transport = new SseMcpTransport(reconnect.url, {}, { reconnectDelayMs: 10 });
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      reconnect.drop();
      await reconnect.waitForGet(2);
      // No endpoint on the second GET yet, so the request must queue rather than throw.
      const pending = transport.request("tools/list");
      reconnect.sendEndpoint();

      const result = (await pending) as { tools: { name: string }[] };
      expect(result.tools.map((tool) => tool.name)).toEqual(["echo"]);
    } finally {
      await transport.close();
    }
  });

  it("keeps a posted request pending across a reconnect and consumes the replayed response", async () => {
    reconnect = await startReconnectServer({ autoReply: false });
    const transport = new SseMcpTransport(reconnect.url, {}, { reconnectDelayMs: 10 });
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      const pending = transport.request("tools/list");
      await reconnect.waitForPost(1);
      reconnect.drop();
      await reconnect.waitForGet(2);
      expect(reconnect.lastEventIds[1]).toBe("1");
      reconnect.sendEndpoint();
      reconnect.releaseReplies();

      const result = (await pending) as { tools: { name: string }[] };
      expect(result.tools.map((tool) => tool.name)).toEqual(["echo"]);
    } finally {
      await transport.close();
    }
  });

  it("retries a failed reconnect GET instead of failing the transport", async () => {
    reconnect = await startReconnectServer();
    const transport = new SseMcpTransport(reconnect.url, {}, { reconnectDelayMs: 10 });
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      reconnect.failNextGet();
      reconnect.drop();
      await reconnect.waitForGet(3);
      expect(reconnect.lastEventIds).toEqual(["", "1", "1"]);
      reconnect.sendEndpoint();

      const result = (await transport.request("tools/list")) as { tools: { name: string }[] };
      expect(result.tools.map((tool) => tool.name)).toEqual(["echo"]);
    } finally {
      await transport.close();
    }
  });

  it("queues a notification while reconnecting and posts it after the endpoint returns", async () => {
    reconnect = await startReconnectServer();
    const transport = new SseMcpTransport(reconnect.url, {}, { reconnectDelayMs: 10 });
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      reconnect.drop();
      await reconnect.waitForGet(2);
      let posted = false;
      const pending = transport.notify("notifications/progress", { progress: 1 }).then(() => {
        posted = true;
      });
      await Promise.resolve();
      expect(posted).toBe(false);

      reconnect.sendEndpoint();
      await pending;
      const post = reconnect.seen.find(
        (entry) =>
          entry.method === "POST" &&
          (entry.body as { method?: string } | undefined)?.method === "notifications/progress",
      );
      expect(post?.url).toBe("/messages?sessionId=s1");
      expect((post?.body as { params?: unknown }).params).toEqual({ progress: 1 });
    } finally {
      await transport.close();
    }
  });

  it("uses the server's retry field as the reconnect delay base", async () => {
    reconnect = await startReconnectServer({ retryMs: 30 });
    const transport = new SseMcpTransport(
      reconnect.url,
      {},
      { reconnectDelayMs: 1000, maxReconnectDelayMs: 5000, jitterRatio: 0 },
    );
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      const before = Date.now();
      reconnect.drop();
      await reconnect.waitForGet(2);
      const elapsed = Date.now() - before;
      expect(elapsed).toBeGreaterThanOrEqual(20);
      expect(elapsed).toBeLessThan(800);
      reconnect.sendEndpoint();

      const result = (await transport.request("tools/list")) as { tools: { name: string }[] };
      expect(result.tools.map((tool) => tool.name)).toEqual(["echo"]);
    } finally {
      await transport.close();
    }
  });

  it("applies exponential backoff, cap, and bounded jitter", () => {
    expect(sseReconnectDelay(100, 0, 5000, 0, () => 0)).toBe(100);
    expect(sseReconnectDelay(100, 2, 5000, 0, () => 0)).toBe(400);
    expect(sseReconnectDelay(100, 10, 5000, 0, () => 0)).toBe(5000);
    expect(sseReconnectDelay(100, 0, 5000, 0.2, () => 0)).toBe(80);
    expect(sseReconnectDelay(100, 0, 5000, 0.2, () => 1)).toBe(120);
  });

  it("stops reconnecting when the transport is closed while a dropped stream is waiting", async () => {
    reconnect = await startReconnectServer();
    const transport = new SseMcpTransport(reconnect.url, {}, { reconnectDelayMs: 10 });
    try {
      const started = transport.start();
      await reconnect.waitForGet(1);
      reconnect.sendEndpoint();
      await started;

      reconnect.drop();
      await reconnect.waitForGet(2);
      const pendingNotify = transport.notify("notifications/progress", {}).then(
        () => undefined,
        (err: unknown) => err as Error,
      );
      await transport.close();
      expect((await pendingNotify)?.message).toMatch(/closed/);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(reconnect.getCount()).toBe(2);
    } finally {
      await transport.close();
    }
  });

  it("sends notifications/cancelled when an SSE request times out", async () => {
    const server = await startLegacyServer({ callDelayMs: 500 });
    handle = server;
    const client = new McpClient(new SseMcpTransport(server.url, {}, { timeoutMs: 100 }));
    try {
      await client.connect();
      await expect(client.callTool("echo", { message: "slow" })).rejects.toThrow(
        /timed out after 100ms/,
      );
      await waitUntil(() =>
        server.seen.some(
          (entry) =>
            entry.body !== undefined &&
            (entry.body as { method?: unknown }).method === "notifications/cancelled",
        ),
      );
      const cancel = server.seen.find(
        (entry) =>
          entry.body !== undefined &&
          (entry.body as { method?: unknown }).method === "notifications/cancelled",
      )?.body as { params?: unknown };
      expect(cancel.params).toEqual({ requestId: 2, reason: "request timed out" });
    } finally {
      await client.close();
    }
  });

  it("aborts an in-flight request and sends notifications/cancelled on caller abort", async () => {
    const server = await startLegacyServer({ callDelayMs: 500 });
    handle = server;
    const client = new McpClient(new SseMcpTransport(server.url, {}, { timeoutMs: 5000 }));
    try {
      await client.connect();
      const controller = new AbortController();
      const pending = client.callTool("echo", { message: "slow" }, { signal: controller.signal });
      setTimeout(() => controller.abort("caller cancelled"), 40);
      await expect(pending).rejects.toMatchObject({
        name: "AbortError",
        message: /MCP SSE request "tools\/call" aborted/,
      });
      await waitUntil(() =>
        server.seen.some(
          (entry) =>
            entry.body !== undefined &&
            (entry.body as { method?: unknown }).method === "notifications/cancelled",
        ),
      );
      const cancel = server.seen.find(
        (entry) =>
          entry.body !== undefined &&
          (entry.body as { method?: unknown }).method === "notifications/cancelled",
      )?.body as { params?: unknown };
      expect(cancel.params).toEqual({ requestId: 2, reason: "caller cancelled" });
    } finally {
      await client.close();
    }
  });

  it("times out when the server never announces an endpoint", async () => {
    handle = await startLegacyServer({ omitEndpoint: true });
    const transport = new SseMcpTransport(handle.url, {}, { timeoutMs: 60 });
    await expect(transport.start()).rejects.toThrow(/endpoint was not announced within 60ms/);
    await transport.close();
  });

  it("rejects non-http URLs", async () => {
    await expect(new SseMcpTransport("ftp://example.com/sse").start()).rejects.toThrow(/must be http\(s\)/);
  });

  it("rejects a request issued before start", async () => {
    await expect(new SseMcpTransport("http://127.0.0.1:1/sse").request("tools/list")).rejects.toThrow(
      /not started/,
    );
  });

  it("rejects a notification issued before start", async () => {
    await expect(
      new SseMcpTransport("http://127.0.0.1:1/sse").notify("notifications/initialized"),
    ).rejects.toThrow(/not started/);
  });
});