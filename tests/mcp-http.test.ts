import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { Socket } from "node:net";
import { McpClient } from "../src/mcp/client.js";
import type { McpNotification } from "../src/mcp/types.js";
import { StreamableHttpMcpTransport } from "../src/mcp/http.js";
import { loadMcpServer } from "../src/mcp/load.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { MapPluginHost } from "../src/plugin/host.js";

interface RequestSeen {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

interface ServerHandle {
  url: string;
  seen: RequestSeen[];
  expireSessions: () => void;
  rejectNewSessions: () => void;
  pushNotification: (notification: unknown, eventId?: string) => void;
  dropNotificationStream: () => void;
  waitForNotificationStream: (count?: number) => Promise<void>;
  close: () => Promise<void>;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function startServer(opts: {
  sse?: boolean;
  crlf?: boolean;
  sessionId?: string;
  protocolVersion?: string;
  omitProtocolVersion?: boolean;
  omitCapabilities?: boolean;
  failStatus?: number;
  deleteStatus?: number;
  notifyOnResourcesList?: boolean;
  getSse?: boolean;
  resourceSubscribe?: boolean;
  callDelayMs?: number;
} = {}): Promise<ServerHandle> {
  const seen: RequestSeen[] = [];
  let sessionCounter = 0;
  let currentSessionId = opts.sessionId;
  const activeSessions = new Set<string>();
  let rejectNewSessions = false;
  let notificationStream: ServerResponse | undefined;
  let notificationStreamCount = 0;
  const notificationStreamWaiters: Array<{ count: number; resolve: () => void }> = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (req.method === "DELETE") {
        seen.push({
          method: "DELETE",
          headers: req.headers as Record<string, string | string[] | undefined>,
          body: undefined,
        });
        res.writeHead(opts.deleteStatus ?? 204);
        res.end();
        return;
      }
      if (req.method === "GET") {
        seen.push({
          method: "GET",
          headers: req.headers as Record<string, string | string[] | undefined>,
          body: undefined,
        });
        if (!opts.getSse) {
          res.writeHead(405, { "content-type": "text/plain" });
          res.end("no SSE stream");
          return;
        }
        const incoming = req.headers["mcp-session-id"];
        const incomingSession = Array.isArray(incoming) ? incoming[0] : incoming;
        if (opts.sessionId && incomingSession !== undefined && !activeSessions.has(incomingSession)) {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("session expired");
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          ...(opts.sessionId && currentSessionId ? { "mcp-session-id": currentSessionId } : {}),
        });
        res.flushHeaders?.();
        notificationStream = res;
        notificationStreamCount += 1;
        for (const waiter of notificationStreamWaiters.splice(0)) {
          if (waiter.count <= notificationStreamCount) waiter.resolve();
          else notificationStreamWaiters.push(waiter);
        }
        res.on("close", () => {
          if (notificationStream === res) notificationStream = undefined;
        });
        return;
      }
      const message = body ? (JSON.parse(body) as { id?: number | null; method?: string; params?: unknown }) : {};
      seen.push({
        method: req.method ?? "",
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: message,
      });

      if (message.method === undefined && message.id !== undefined && message.id !== null) {
        // A JSON-RPC response sent by the client for a server-initiated request.
        res.writeHead(202, { "content-type": "application/json" });
        res.end();
        return;
      }

      if (opts.sessionId && message.method !== "initialize" && message.id !== undefined && message.id !== null) {
        const incoming = req.headers["mcp-session-id"];
        const incomingSession = Array.isArray(incoming) ? incoming[0] : incoming;
        if (incomingSession !== undefined && !activeSessions.has(incomingSession)) {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("session expired");
          return;
        }
      }

      const reply = (id: number, result: unknown, notifications: unknown[] = []): void => {
        const payload = { jsonrpc: "2.0", id, result };
        const sessionHeader = opts.sessionId && currentSessionId ? { "mcp-session-id": currentSessionId } : {};
        if (opts.sse) {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            ...sessionHeader,
          });
          const sep = opts.crlf ? "\r\n" : "\n";
          const frames = [...notifications, payload]
            .map((message) => `data: ${JSON.stringify(message)}${sep}${sep}`)
            .join("");
          res.end(frames);
        } else {
          res.writeHead(200, {
            "content-type": "application/json",
            ...sessionHeader,
          });
          res.end(JSON.stringify(payload));
        }
      };

      const respond = (method: string, id: number): void => {
        if (opts.failStatus !== undefined) {
          res.writeHead(opts.failStatus, { "content-type": "text/plain" });
          res.end("boom");
          return;
        }
        switch (method) {
          case "initialize": {
            if (opts.sessionId) {
              sessionCounter += 1;
              currentSessionId = sessionCounter === 1 ? opts.sessionId : `${opts.sessionId}-${String(sessionCounter)}`;
              if (!rejectNewSessions) activeSessions.add(currentSessionId);
            }
            const result: Record<string, unknown> = {
              ...(opts.omitProtocolVersion ? {} : { protocolVersion: opts.protocolVersion ?? "2024-11-05" }),
              capabilities: opts.omitCapabilities
                ? {}
                : {
                    resources: opts.resourceSubscribe ? { subscribe: true } : {},
                    prompts: {},
                  },
              serverInfo: { name: "web", version: "1.0.0" },
            };
            reply(id, result);
            return;
          }
          case "tools/list":
            reply(id, {
              tools: [
                { name: "echo", description: "echo", inputSchema: { type: "object", properties: {} } },
              ],
            });
            return;
          case "tools/call":
            if (opts.callDelayMs !== undefined) {
              setTimeout(() => {
                if (res.writableEnded || res.destroyed) return;
                reply(id, { content: [{ type: "text", text: "ok" }] });
              }, opts.callDelayMs);
              return;
            }
            reply(id, { content: [{ type: "text", text: "ok" }] });
            return;
          case "resources/list":
            reply(
              id,
              { resources: [{ uri: "file:///r", name: "r" }] },
              opts.notifyOnResourcesList
                ? [
                    {
                      jsonrpc: "2.0",
                      method: "notifications/resources/updated",
                      params: { uri: "file:///r" },
                    },
                  ]
                : [],
            );
            return;
          case "resources/read":
            reply(id, { contents: [{ uri: "file:///r", text: "body" }] });
            return;
          case "resources/subscribe":
          case "resources/unsubscribe":
            reply(id, {});
            return;
          case "prompts/list":
            reply(id, { prompts: [{ name: "p", description: "pd" }] });
            return;
          case "prompts/get":
            reply(id, { messages: [{ role: "user", content: { type: "text", text: "rendered" } }] });
            return;
          default:
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `no such method ${method}` } }));
        }
      };

      if (message.id === undefined || message.id === null) {
        if (opts.sessionId) {
          const incoming = req.headers["mcp-session-id"];
          const incomingSession = Array.isArray(incoming) ? incoming[0] : incoming;
          if (incomingSession !== undefined && !activeSessions.has(incomingSession)) {
            res.writeHead(404, { "content-type": "text/plain" });
            res.end("session expired");
            return;
          }
        }
        // notification (e.g. notifications/initialized): 202 with no body.
        res.writeHead(202, { "content-type": "application/json" });
        res.end();
        return;
      }
      respond(message.method ?? "", message.id);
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
    url: `http://127.0.0.1:${String(port)}/mcp`,
    seen,
    expireSessions: () => activeSessions.clear(),
    rejectNewSessions: () => {
      rejectNewSessions = true;
    },
    pushNotification: (notification, eventId) => {
      const stream = notificationStream;
      if (!stream || stream.writableEnded) return;
      const idLine = eventId !== undefined ? `id: ${eventId}\n` : "";
      stream.write(`${idLine}event: message\ndata: ${JSON.stringify(notification)}\n\n`);
    },
    dropNotificationStream: () => {
      const stream = notificationStream;
      notificationStream = undefined;
      if (stream && !stream.writableEnded) stream.end();
    },
    waitForNotificationStream: (count = 1) =>
      new Promise<void>((resolve) => {
        if (notificationStreamCount >= count) resolve();
        else notificationStreamWaiters.push({ count, resolve });
      }),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let handle: ServerHandle | undefined;

afterEach(async () => {
  await handle?.close();
  handle = undefined;
});

describe("StreamableHttpMcpTransport", () => {
  it("speaks initialize/tools/resources/prompts over a JSON endpoint", async () => {
    handle = await startServer();
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      const init = await client.connect();
      expect(init.serverInfo.name).toBe("web");
      expect(init.protocolVersion).toBe("2024-11-05");

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["echo"]);

      const call = await client.callTool("echo", {});
      expect(call.content[0]?.text).toBe("ok");

      const resources = await client.listResources();
      expect(resources[0]?.uri).toBe("file:///r");

      const contents = await client.readResource("file:///r");
      expect(contents[0]?.text).toBe("body");

      const prompts = await client.listPrompts();
      expect(prompts[0]?.name).toBe("p");

      const rendered = await client.getPrompt("p");
      expect((rendered.messages[0]?.content as { text?: string } | undefined)?.text).toBe("rendered");
    } finally {
      await client.close();
    }
  });

  it("parses a streamable HTTP (SSE) response", async () => {
    handle = await startServer({ sse: true });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      const init = await client.connect();
      expect(init.serverInfo.name).toBe("web");
      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["echo"]);
    } finally {
      await client.close();
    }
  });

  it("delivers inline SSE notifications to client listeners", async () => {
    handle = await startServer({ sse: true, notifyOnResourcesList: true });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await client.connect();
      const received = new Promise<McpNotification>((resolve) => {
        client.onNotification(resolve);
      });
      await client.listResources();
      const notification = await received;
      expect(notification.method).toBe("notifications/resources/updated");
      expect(notification.params).toEqual({ uri: "file:///r" });
    } finally {
      await client.close();
    }
  });

  it("opens a GET SSE stream and resumes it with Last-Event-ID", async () => {
    handle = await startServer({ getSse: true, sessionId: "sess-get", protocolVersion: "2025-06-18" });
    const client = new McpClient(
      new StreamableHttpMcpTransport(handle.url, {}, { reconnectDelayMs: 10 }),
    );
    try {
      await client.connect();
      await handle.waitForNotificationStream();
      const seen: McpNotification[] = [];
      client.onNotification((notification) => seen.push(notification));

      handle.pushNotification(
        { jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: "file:///r" } },
        "evt-1",
      );
      await waitUntil(() => seen.length === 1);
      expect(seen[0]).toEqual({
        jsonrpc: "2.0",
        method: "notifications/resources/updated",
        params: { uri: "file:///r" },
      });

      const firstGet = handle.seen.find((entry) => entry.method === "GET");
      expect(firstGet?.headers["accept"]).toBe("text/event-stream");
      expect(firstGet?.headers["mcp-session-id"]).toBe("sess-get");
      expect(firstGet?.headers["mcp-protocol-version"]).toBe("2025-06-18");
      expect(firstGet?.headers["last-event-id"]).toBeUndefined();

      handle.dropNotificationStream();
      await handle.waitForNotificationStream(2);
      const gets = handle.seen.filter((entry) => entry.method === "GET");
      expect(gets).toHaveLength(2);
      expect(gets[1]?.headers["last-event-id"]).toBe("evt-1");
      expect(gets[1]?.headers["mcp-session-id"]).toBe("sess-get");
      expect(gets[1]?.headers["mcp-protocol-version"]).toBe("2025-06-18");

      handle.pushNotification(
        { jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: "file:///r2" } },
        "evt-2",
      );
      await waitUntil(() => seen.length === 2);
      expect(seen[1]?.params).toEqual({ uri: "file:///r2" });
    } finally {
      await client.close();
    }
  });

  it("reopens the GET stream with the new session after 404 reinitialization", async () => {
    const server = await startServer({
      getSse: true,
      sessionId: "sess-reset",
      protocolVersion: "2025-06-18",
    });
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { reconnectDelayMs: 10 }),
    );
    try {
      await client.connect();
      await server.waitForNotificationStream(1);
      const seen: McpNotification[] = [];
      client.onNotification((notification) => seen.push(notification));
      server.pushNotification(
        { jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: "file:///r" } },
        "old-1",
      );
      await waitUntil(() => seen.length === 1);

      server.expireSessions();
      await client.listTools();
      await server.waitForNotificationStream(2);
      const gets = server.seen.filter((entry) => entry.method === "GET");
      expect(gets).toHaveLength(2);
      expect(gets[1]?.headers["mcp-session-id"]).toBe("sess-reset-2");
      expect(gets[1]?.headers["last-event-id"]).toBeUndefined();
      expect(gets[1]?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    } finally {
      await client.close();
    }
  });

  it("answers server-initiated ping requests on the GET SSE stream", async () => {
    const server = await startServer({
      getSse: true,
      sessionId: "sess-srv",
      protocolVersion: "2025-06-18",
    });
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { reconnectDelayMs: 10 }),
    );
    try {
      await client.connect();
      await server.waitForNotificationStream();
      server.pushNotification({ jsonrpc: "2.0", id: "srv-1", method: "ping" });
      await waitUntil(() =>
        server.seen.some(
          (entry) =>
            entry.method === "POST" &&
            (entry.body as { id?: unknown; result?: unknown }).id === "srv-1",
        ),
      );
      const reply = server.seen.find(
        (entry) =>
          entry.method === "POST" &&
          (entry.body as { id?: unknown; result?: unknown }).id === "srv-1",
      )?.body as { jsonrpc?: string; id?: string; result?: unknown; error?: unknown };
      expect(reply).toMatchObject({ jsonrpc: "2.0", id: "srv-1", result: {} });
      expect(reply.error).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("aborts a server request on notifications/cancelled and suppresses its response", async () => {
    const server = await startServer({
      getSse: true,
      sessionId: "sess-cancel",
      protocolVersion: "2025-06-18",
    });
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { reconnectDelayMs: 10 }),
    );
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
      await server.waitForNotificationStream();
      server.pushNotification({ jsonrpc: "2.0", id: "srv-cancel", method: "sampling/createMessage" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      server.pushNotification({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "srv-cancel", reason: "server cancelled" },
      });
      await waitUntil(() => aborted);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(
        server.seen.some(
          (entry) =>
            entry.method === "POST" &&
            (entry.body as { id?: unknown } | undefined)?.id === "srv-cancel",
        ),
      ).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("does not reopen the GET stream after a 405 response", async () => {
    const server = await startServer();
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { reconnectDelayMs: 10 }),
    );
    try {
      await client.connect();
      await waitUntil(() => server.seen.some((entry) => entry.method === "GET"));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(server.seen.filter((entry) => entry.method === "GET")).toHaveLength(1);

      await client.listTools();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(server.seen.filter((entry) => entry.method === "GET")).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("restores resource subscriptions after session reinitialization", async () => {
    const server = await startServer({
      sessionId: "sess-sub",
      protocolVersion: "2025-06-18",
      resourceSubscribe: true,
      getSse: true,
    });
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { reconnectDelayMs: 10 }),
    );
    const postsFor = (method: string) =>
      server.seen.filter(
        (entry) =>
          entry.method === "POST" &&
          (entry.body as { method?: unknown } | undefined)?.method === method,
      );
    try {
      await client.connect();
      await client.subscribeResource("file:///r");
      expect(postsFor("resources/subscribe")).toHaveLength(1);

      server.expireSessions();
      await client.listTools();
      expect(postsFor("resources/subscribe")).toHaveLength(2);
      expect(
        (postsFor("resources/subscribe")[1]?.body as { params?: unknown } | undefined)?.params,
      ).toEqual({ uri: "file:///r" });

      await client.unsubscribeResource("file:///r");
      server.expireSessions();
      await client.listTools();
      expect(postsFor("resources/subscribe")).toHaveLength(2);
      expect(postsFor("resources/unsubscribe")).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("sends notifications/cancelled when an HTTP request times out", async () => {
    const server = await startServer({ callDelayMs: 500 });
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { timeoutMs: 100 }),
    );
    try {
      await client.connect();
      await expect(client.callTool("echo", {})).rejects.toThrow(/timed out after 100ms/);
      await waitUntil(() =>
        server.seen.some(
          (entry) =>
            entry.method === "POST" &&
            (entry.body as { method?: unknown } | undefined)?.method === "notifications/cancelled",
        ),
      );
      const cancel = server.seen.find(
        (entry) =>
          entry.method === "POST" &&
          (entry.body as { method?: unknown } | undefined)?.method === "notifications/cancelled",
      )?.body as { params?: unknown };
      expect(cancel.params).toEqual({ requestId: 2, reason: "request timed out" });
    } finally {
      await client.close();
    }
  });

  it("aborts an in-flight request and sends notifications/cancelled on caller abort", async () => {
    const server = await startServer({ callDelayMs: 500 });
    handle = server;
    const client = new McpClient(
      new StreamableHttpMcpTransport(server.url, {}, { timeoutMs: 5000 }),
    );
    try {
      await client.connect();
      const controller = new AbortController();
      const pending = client.callTool("echo", {}, { signal: controller.signal });
      setTimeout(() => controller.abort("caller cancelled"), 40);
      await expect(pending).rejects.toMatchObject({
        name: "AbortError",
        message: /MCP HTTP request "tools\/call" aborted/,
      });
      await waitUntil(() =>
        server.seen.some(
          (entry) =>
            entry.method === "POST" &&
            (entry.body as { method?: unknown } | undefined)?.method === "notifications/cancelled",
        ),
      );
      const cancel = server.seen.find(
        (entry) =>
          entry.method === "POST" &&
          (entry.body as { method?: unknown } | undefined)?.method === "notifications/cancelled",
      )?.body as { params?: unknown };
      expect(cancel.params).toEqual({ requestId: 2, reason: "caller cancelled" });
    } finally {
      await client.close();
    }
  });

  it("parses CRLF-delimited SSE events", async () => {
    handle = await startServer({ sse: true, crlf: true });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      const init = await client.connect();
      expect(init.serverInfo.name).toBe("web");
    } finally {
      await client.close();
    }
  });

  it("replays the Mcp-Session-Id header on subsequent requests", async () => {
    handle = await startServer({ sessionId: "sess-123" });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await client.connect();
      await client.listTools();
      const second = handle.seen.find((s) => (s.body as { method?: string })?.method === "tools/list");
      expect(second?.headers["mcp-session-id"]).toBe("sess-123");
    } finally {
      await client.close();
    }
  });

  it("offers 2025-06-18 and replays MCP-Protocol-Version after negotiating it", async () => {
    handle = await startServer({ sessionId: "sess-618", protocolVersion: "2025-06-18" });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      const init = await client.connect();
      expect(init.protocolVersion).toBe("2025-06-18");

      const initialize = handle.seen.find((s) => (s.body as { method?: string })?.method === "initialize");
      expect((initialize?.body as { params?: { protocolVersion?: string } })?.params?.protocolVersion).toBe(
        "2025-06-18",
      );
      const initialized = handle.seen.find(
        (s) => (s.body as { method?: string })?.method === "notifications/initialized",
      );
      expect(initialized?.headers["mcp-protocol-version"]).toBe("2025-06-18");
      expect(initialized?.headers["mcp-session-id"]).toBe("sess-618");

      await client.listTools();
      const list = handle.seen.find((s) => (s.body as { method?: string })?.method === "tools/list");
      expect(list?.headers["mcp-protocol-version"]).toBe("2025-06-18");
      expect(list?.headers["mcp-session-id"]).toBe("sess-618");
    } finally {
      await client.close();
    }
  });

  it("terminates a stateful session with DELETE on close", async () => {
    handle = await startServer({ sessionId: "sess-del", protocolVersion: "2025-06-18" });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    await client.connect();
    await client.close();
    const deletes = handle.seen.filter((entry) => entry.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.headers["mcp-session-id"]).toBe("sess-del");
    expect(deletes[0]?.headers["mcp-protocol-version"]).toBe("2025-06-18");
    // Closing again is idempotent and does not repeat the DELETE.
    await client.close();
    expect(handle.seen.filter((entry) => entry.method === "DELETE")).toHaveLength(1);
  });

  it("does not send DELETE when the server did not issue a session id", async () => {
    handle = await startServer();
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    await client.connect();
    await client.close();
    expect(handle.seen.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
  });

  it("ignores a server that rejects session termination with 405", async () => {
    handle = await startServer({ sessionId: "sess-405", deleteStatus: 405 });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    await client.connect();
    await expect(client.close()).resolves.toBeUndefined();
    expect(handle.seen.filter((entry) => entry.method === "DELETE")).toHaveLength(1);
  });

  it("reinitializes and retries once when a session expires with 404", async () => {
    handle = await startServer({ sessionId: "sess-exp", protocolVersion: "2025-06-18" });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await client.connect();
      handle.expireSessions();

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["echo"]);

      const initializes = handle.seen.filter(
        (entry) => (entry.body as { method?: string })?.method === "initialize",
      );
      expect(initializes).toHaveLength(2);
      expect(initializes[1]?.headers["mcp-session-id"]).toBeUndefined();
      expect(initializes[1]?.headers["mcp-protocol-version"]).toBeUndefined();

      const initialized = handle.seen.filter(
        (entry) => (entry.body as { method?: string })?.method === "notifications/initialized",
      );
      expect(initialized).toHaveLength(2);
      expect(initialized[1]?.headers["mcp-session-id"]).toBe("sess-exp-2");
      expect(initialized[1]?.headers["mcp-protocol-version"]).toBe("2025-06-18");

      const listCalls = handle.seen.filter(
        (entry) => (entry.body as { method?: string })?.method === "tools/list",
      );
      expect(listCalls).toHaveLength(2);
      expect(listCalls[0]?.headers["mcp-session-id"]).toBe("sess-exp");
      expect(listCalls[1]?.headers["mcp-session-id"]).toBe("sess-exp-2");
    } finally {
      await client.close();
    }
    const deletes = handle.seen.filter((entry) => entry.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.headers["mcp-session-id"]).toBe("sess-exp-2");
  });

  it("keeps a 404 without a session id as a normal transport error", async () => {
    handle = await startServer({ failStatus: 404 });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await expect(client.connect()).rejects.toThrow(/status 404/);
    } finally {
      await client.close();
    }
    expect(
      handle.seen.filter((entry) => (entry.body as { method?: string })?.method === "initialize"),
    ).toHaveLength(1);
  });

  it("does not loop when the new session is rejected during reinitialization", async () => {
    handle = await startServer({ sessionId: "sess-reject", protocolVersion: "2025-06-18" });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await client.connect();
      handle.expireSessions();
      handle.rejectNewSessions();
      await expect(client.listTools()).rejects.toThrow(/session expired/);
      expect(
        handle.seen.filter((entry) => (entry.body as { method?: string })?.method === "initialize"),
      ).toHaveLength(2);
    } finally {
      await client.close();
    }
  });

  it("does not send MCP-Protocol-Version to a 2024-11-05 server", async () => {
    handle = await startServer();
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      const init = await client.connect();
      expect(init.protocolVersion).toBe("2024-11-05");
      await client.listTools();
      const list = handle.seen.find((s) => (s.body as { method?: string })?.method === "tools/list");
      expect(list?.headers["mcp-protocol-version"]).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("refuses an unsupported protocol version", async () => {
    handle = await startServer({ protocolVersion: "2099-01-01" });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await expect(client.connect()).rejects.toThrow(/speaks protocol version "2099-01-01"/);
    } finally {
      await client.close();
    }
  });

  it("rejects a non-2xx response with the status", async () => {
    handle = await startServer({ failStatus: 503 });
    const client = new McpClient(new StreamableHttpMcpTransport(handle.url));
    try {
      await expect(client.connect()).rejects.toThrow(/status 503/);
    } finally {
      await client.close();
    }
  });
});

describe("loadMcpServer over Streamable HTTP", () => {
  it("registers tools, resources and prompts from an HTTP server", async () => {
    handle = await startServer();
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, { name: "web", url: handle.url });
    try {
      expect(loaded.serverInfo.name).toBe("web");
      expect(loaded.toolCount).toBe(6); // 1 tool + 3 resource tools + 2 prompt tools
      expect(registry.get("mcp__web__echo")).toBeDefined();
      expect(registry.get("mcp__web__list_resources")).toBeDefined();
      expect(registry.get("mcp__web__list_resource_templates")).toBeDefined();
      expect(registry.get("mcp__web__get_prompt")).toBeDefined();
    } finally {
      await loaded.client.close();
    }
  });

  it("keeps a header value out of the error when the server fails", async () => {
    handle = await startServer({ failStatus: 500 });
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const failure = await loadMcpServer(host, {
      name: "web",
      url: handle.url,
      headers: { Authorization: "Bearer super-secret-header-value" },
    }).then(
      () => undefined,
      (err: unknown) => err as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toMatch(/status 500/);
    expect(failure?.message).not.toContain("super-secret-header-value");
  });
});
