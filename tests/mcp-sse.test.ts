import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { Socket } from "node:net";
import { McpClient } from "../src/mcp/client.js";
import { SseMcpTransport } from "../src/mcp/sse.js";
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
}

interface ServerHandle {
  url: string;
  seen: SeenRequest[];
  close: () => Promise<void>;
}

function replyFor(message: { id: number; method?: string; params?: unknown }): unknown {
  const params = message.params as
    | { name?: string; arguments?: { message?: string }; uri?: string }
    | undefined;
  switch (message.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2024-11-05",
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
        if (body && body.id !== undefined && body.method !== options.dropMethod) {
          const payload = replyFor(body as { id: number; method?: string; params?: unknown });
          const frame = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
          setTimeout(() => {
            if (!stream || stream.writableEnded) return;
            const halfway = Math.floor(frame.length / 2);
            stream.write(frame.slice(0, halfway));
            setTimeout(() => {
              if (!stream || stream.writableEnded) return;
              stream.write(frame.slice(halfway));
            }, 2);
          }, 2);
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

describe("SseMcpTransport", () => {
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
      expect(loaded.toolCount).toBe(5); // 1 tool + 2 resource tools + 2 prompt tools
      expect(registry.get("mcp__legacy__echo")).toBeDefined();
      expect(registry.get("mcp__legacy__list_resources")).toBeDefined();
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

  it("rejects a pending request when the SSE stream closes", async () => {
    handle = await startLegacyServer({ dropMethod: "tools/list", endStreamOnDrop: true });
    const client = new McpClient(new SseMcpTransport(handle.url));
    try {
      await client.connect();
      await expect(client.listTools()).rejects.toThrow(/MCP SSE stream closed/);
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
});