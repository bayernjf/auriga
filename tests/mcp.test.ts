import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpClient } from "../src/mcp/client.js";
import { StdioMcpTransport } from "../src/mcp/stdio.js";
import type { McpTransport } from "../src/mcp/stdio.js";
import type {
  McpNotification,
  McpRequestOptions,
  McpRoot,
  McpServerRequest,
  McpServerRequestHandler,
  McpServerResponse,
} from "../src/mcp/types.js";
import { mcpResultToToolResult, mcpToolToAurigaTool } from "../src/mcp/adapter.js";
import { loadMcpServer, mcpRootsForCwd } from "../src/mcp/load.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { MapPluginHost } from "../src/plugin/host.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";

const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
const command = process.execPath;

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function makeClient(): McpClient {
  return new McpClient(new StdioMcpTransport(command, [serverPath]));
}

function makeFakeTransport(
  request: (method: string, params?: unknown, options?: McpRequestOptions) => unknown | Promise<unknown>,
): McpTransport & {
  readonly calls: Array<{ method: string; params?: unknown }>;
  emitNotification: (notification: McpNotification) => void;
  emitServerRequest: (request: McpServerRequest) => Promise<McpServerResponse>;
} {
  const calls: Array<{ method: string; params?: unknown }> = [];
  let notificationHandler: ((notification: McpNotification) => void) | undefined;
  let requestHandler: McpServerRequestHandler | undefined;
  return {
    calls,
    async start() {},
    async request(method: string, params?: unknown, options?: McpRequestOptions) {
      calls.push({ method, ...(params !== undefined ? { params } : {}) });
      return await request(method, params, options);
    },
    async notify() {},
    async close() {},
    setNotificationHandler(handler) {
      notificationHandler = handler;
    },
    emitNotification(notification) {
      notificationHandler?.(notification);
    },
    setRequestHandler(handler) {
      requestHandler = handler;
    },
    async emitServerRequest(request) {
      if (!requestHandler) return { error: { code: -32601, message: "no request handler" } };
      return await requestHandler(request, { signal: new AbortController().signal });
    },
  };
}

describe("McpClient over stdio", () => {
  it("connects, lists tools and calls them", async () => {
    const client = makeClient();
    try {
      const info = await client.connect();
      expect(info.serverInfo.name).toBe("mock");
      expect(info.serverInfo.version).toBe("1.0.0");
      expect(info.protocolVersion).toBe("2024-11-05");

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["echo", "add"]);

      const echo = await client.callTool("echo", { message: "hi" });
      expect(echo.content[0]?.text).toBe("hi");

      const add = await client.callTool("add", { a: 2, b: 3 });
      expect(add.content[0]?.text).toBe("5");
    } finally {
      await client.close();
    }
  });

  it("surfaces an isError result without throwing", async () => {
    const client = makeClient();
    try {
      await client.connect();
      const result = await client.callTool("nope", {});
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("unknown tool");
    } finally {
      await client.close();
    }
  });

  it("times out a hung request, ignores the late response, and stays usable", async () => {
    const client = new McpClient(
      new StdioMcpTransport(
        command,
        [serverPath],
        { MCP_MOCK_CALL_DELAY_MS: "700", MCP_MOCK_DELAY_TOOL: "echo" },
        { timeoutMs: 300 },
      ),
    );
    try {
      await client.connect();
      await expect(client.callTool("echo", { message: "slow" })).rejects.toThrow(
        /MCP stdio request "tools\/call" timed out after 300ms/,
      );
      // Let the late response arrive; it must be ignored without breaking the
      // transport for subsequent calls.
      await new Promise((resolve) => setTimeout(resolve, 800));
      const add = await client.callTool("add", { a: 2, b: 3 });
      expect(add.content[0]?.text).toBe("5");
    } finally {
      await client.close();
    }
  });

  it("sends notifications/cancelled when a request times out", async () => {
    const client = new McpClient(
      new StdioMcpTransport(
        command,
        [serverPath],
        {
          MCP_MOCK_CALL_DELAY_MS: "500",
          MCP_MOCK_DELAY_TOOL: "echo",
          MCP_MOCK_REPORT_CANCELLATIONS: "1",
        },
        { timeoutMs: 150 },
      ),
    );
    try {
      await client.connect();
      await expect(client.callTool("echo", { message: "slow" })).rejects.toThrow(
        /timed out after 150ms/,
      );
      const report = await client.callTool("add", { a: 1, b: 2 });
      expect(report.content[0]?.text).toBe(
        'cancelled:[{"requestId":2,"reason":"request timed out"}]',
      );
    } finally {
      await client.close();
    }
  });

  it("aborts an in-flight request when the caller signal fires", async () => {
    const client = new McpClient(
      new StdioMcpTransport(
        command,
        [serverPath],
        {
          MCP_MOCK_CALL_DELAY_MS: "500",
          MCP_MOCK_DELAY_TOOL: "echo",
          MCP_MOCK_REPORT_CANCELLATIONS: "1",
        },
        { timeoutMs: 5000 },
      ),
    );
    try {
      await client.connect();
      const controller = new AbortController();
      const pending = client.callTool("echo", { message: "slow" }, { signal: controller.signal });
      setTimeout(() => controller.abort("caller cancelled"), 40);
      await expect(pending).rejects.toMatchObject({
        name: "AbortError",
        message: /MCP stdio request "tools\/call" aborted/,
      });
      const report = await client.callTool("add", { a: 1, b: 2 });
      expect(report.content[0]?.text).toBe(
        'cancelled:[{"requestId":2,"reason":"caller cancelled"}]',
      );
    } finally {
      await client.close();
    }
  });

  it("rejects an already-aborted request without sending it", async () => {
    const client = new McpClient(new StdioMcpTransport(command, [serverPath], {}, { timeoutMs: 5000 }));
    try {
      await client.connect();
      const controller = new AbortController();
      controller.abort();
      await expect(
        client.callTool("echo", { message: "x" }, { signal: controller.signal }),
      ).rejects.toMatchObject({
        name: "AbortError",
        message: /MCP stdio request "tools\/call" aborted/,
      });
      const add = await client.callTool("add", { a: 2, b: 3 });
      expect(add.content[0]?.text).toBe("5");
    } finally {
      await client.close();
    }
  });

  it("rejects the pending request when the server exits mid-call", async () => {
    const client = new McpClient(
      new StdioMcpTransport(command, [serverPath], { MCP_MOCK_EXIT_ON_CALL: "1" }, { timeoutMs: 5000 }),
    );
    try {
      await client.connect();
      await expect(client.callTool("echo", { message: "x" })).rejects.toThrow(
        /MCP stdio server exited \(code 0\)/,
      );
      // Once the child is gone, new requests fail fast instead of hanging.
      await expect(client.callTool("echo", { message: "x" })).rejects.toThrow(
        /MCP stdio server exited \(code 0\)/,
      );
    } finally {
      await client.close();
    }
  });

  it("rejects pending requests when the client closes", async () => {
    const client = new McpClient(
      new StdioMcpTransport(command, [serverPath], { MCP_MOCK_CALL_DELAY_MS: "300" }, { timeoutMs: 5000 }),
    );
    try {
      await client.connect();
      const pending = client.callTool("echo", { message: "x" });
      const expectation = expect(pending).rejects.toThrow(/MCP stdio transport closed/);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await client.close();
      await expectation;
    } finally {
      await client.close();
    }
  });

  it("refuses a server that negotiates an unsupported protocol version", async () => {
    const client = new McpClient(
      new StdioMcpTransport(command, [serverPath], { MCP_MOCK_PROTOCOL_VERSION: "2099-01-01" }),
    );
    try {
      await expect(client.connect()).rejects.toThrow(
        /speaks protocol version "2099-01-01".*only supports 2024-11-05, 2025-03-26, 2025-06-18/,
      );
    } finally {
      await client.close();
    }
  });

  it("accepts a server negotiating 2025-06-18 over stdio", async () => {
    const client = new McpClient(
      new StdioMcpTransport(command, [serverPath], { MCP_MOCK_PROTOCOL_VERSION: "2025-06-18" }),
    );
    try {
      const info = await client.connect();
      expect(info.protocolVersion).toBe("2025-06-18");
      const echo = await client.callTool("echo", { message: "new" });
      expect(echo.content[0]?.text).toBe("new");
    } finally {
      await client.close();
    }
  });

  it("refuses an unsupported preferred version before starting a transport", () => {
    expect(
      () =>
        new McpClient(new StdioMcpTransport(command, [serverPath]), {
          preferredProtocolVersion: "1999-01-01",
        }),
    ).toThrow(/cannot offer protocol version "1999-01-01"/);
  });

  it("refuses an initialize response without a protocol version", async () => {
    const client = new McpClient(
      new StdioMcpTransport(command, [serverPath], { MCP_MOCK_OMIT_PROTOCOL_VERSION: "1" }),
    );
    try {
      await expect(client.connect()).rejects.toThrow(/missing protocolVersion/);
    } finally {
      await client.close();
    }
  });

  it("lists and reads resources, and lists and renders prompts", async () => {
    const client = makeClient();
    try {
      await client.connect();

      const resources = await client.listResources();
      expect(resources.map((r) => r.name)).toEqual(["readme"]);

      const templates = await client.listResourceTemplates();
      expect(templates.map((t) => t.uriTemplate)).toEqual(["file:///notes/{name}"]);

      const contents = await client.readResource("file:///notes/readme");
      expect(contents[0]?.text).toBe("resource body for file:///notes/readme");

      const prompts = await client.listPrompts();
      expect(prompts.map((p) => p.name)).toEqual(["summarize"]);

      const rendered = await client.getPrompt("summarize", { text: "hello" });
      expect(rendered.messages[0]?.role).toBe("user");
      expect((rendered.messages[0]?.content as { text?: string } | undefined)?.text).toBe(
        "summarize: hello",
      );
    } finally {
      await client.close();
    }
  });
});

describe("McpClient pagination", () => {
  it("follows nextCursor across tools, resources, resource templates and prompts", async () => {
    const transport = makeFakeTransport((method, params) => {
      const cursor = (params as { cursor?: string } | undefined)?.cursor;
      if (method === "tools/list") {
        return cursor === undefined
          ? { tools: [{ name: "first", inputSchema: {} }], nextCursor: "tools-2" }
          : { tools: [{ name: "second", inputSchema: {} }] };
      }
      if (method === "resources/list") {
        return cursor === undefined
          ? { resources: [{ uri: "file:///a", name: "a" }], nextCursor: "resources-2" }
          : { resources: [{ uri: "file:///b", name: "b" }] };
      }
      if (method === "resources/templates/list") {
        return cursor === undefined
          ? { resourceTemplates: [{ uriTemplate: "file:///a/{x}", name: "a" }], nextCursor: "templates-2" }
          : { resourceTemplates: [{ uriTemplate: "file:///b/{x}", name: "b" }] };
      }
      if (method === "prompts/list") {
        return cursor === undefined
          ? { prompts: [{ name: "p1" }], nextCursor: "prompts-2" }
          : { prompts: [{ name: "p2" }] };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);

    expect((await client.listTools()).map((tool) => tool.name)).toEqual(["first", "second"]);
    expect((await client.listResources()).map((resource) => resource.uri)).toEqual([
      "file:///a",
      "file:///b",
    ]);
    expect((await client.listResourceTemplates()).map((template) => template.uriTemplate)).toEqual([
      "file:///a/{x}",
      "file:///b/{x}",
    ]);
    expect((await client.listPrompts()).map((prompt) => prompt.name)).toEqual(["p1", "p2"]);

    expect(transport.calls).toEqual([
      { method: "tools/list" },
      { method: "tools/list", params: { cursor: "tools-2" } },
      { method: "resources/list" },
      { method: "resources/list", params: { cursor: "resources-2" } },
      { method: "resources/templates/list" },
      { method: "resources/templates/list", params: { cursor: "templates-2" } },
      { method: "prompts/list" },
      { method: "prompts/list", params: { cursor: "prompts-2" } },
    ]);
  });

  it("rejects a repeated pagination cursor instead of looping forever", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "tools/list") return { tools: [], nextCursor: "same" };
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    await expect(client.listTools()).rejects.toThrow(/pagination repeated cursor "same"/);
    expect(transport.calls).toHaveLength(2);
  });

  it("rejects an invalid nextCursor value", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "resources/list") return { resources: [], nextCursor: 42 };
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    await expect(client.listResources()).rejects.toThrow(/invalid nextCursor/);
  });
});

describe("mcpResultToToolResult", () => {
  it("joins text content into output", () => {
    const result = mcpResultToToolResult({
      content: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
    });
    expect(result).toEqual({ ok: true, output: "ab", truncated: false });
  });

  it("marks isError as a failed result", () => {
    const result = mcpResultToToolResult({
      content: [{ type: "text", text: "boom" }],
      isError: true,
    });
    expect(result.ok).toBe(false);
    expect(result.output).toBe("boom");
    expect(result.error).toBe("boom");
  });

  it("prefers text content when structuredContent is also present", () => {
    const result = mcpResultToToolResult({
      content: [{ type: "text", text: "{\"temperature\":22.5}" }],
      structuredContent: { temperature: 22.5 },
    });
    expect(result).toEqual({ ok: true, output: "{\"temperature\":22.5}", truncated: false });
  });

  it("falls back to structuredContent JSON when no text content is present", () => {
    const result = mcpResultToToolResult({
      content: [],
      structuredContent: { temperature: 22.5, conditions: "Partly cloudy" },
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.output)).toEqual({ temperature: 22.5, conditions: "Partly cloudy" });
  });

  it("falls back to structuredContent JSON for an isError result without text", () => {
    const result = mcpResultToToolResult({
      content: [{ type: "image", data: "ignored" }],
      structuredContent: { reason: "rate limited" },
      isError: true,
    });
    expect(result.ok).toBe(false);
    expect(result.output).toBe('{"reason":"rate limited"}');
    expect(result.error).toBe('{"reason":"rate limited"}');
  });

  it("keeps an empty output when neither text nor structuredContent exists", () => {
    const result = mcpResultToToolResult({
      content: [{ type: "image", data: "ignored" }],
    });
    expect(result).toEqual({ ok: true, output: "", truncated: false });
  });
});

describe("MCP server request cancellation", () => {
  it("aborts a server-initiated handler on notifications/cancelled and suppresses its response", async () => {
    const client = new McpClient(
      new StdioMcpTransport(
        command,
        [serverPath],
        {
          MCP_MOCK_CANCEL_SERVER_REQUEST_ON_CALL: "1",
          MCP_MOCK_REPORT_SERVER_REQUEST_RESPONSES: "1",
        },
        { timeoutMs: 5000 },
      ),
    );
    let signal: AbortSignal | undefined;
    let aborted = false;
    client.setRequestHandler(async (_request, context) => {
      signal = context.signal;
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
      const echo = await client.callTool("echo", { message: "trigger" });
      expect(echo.content[0]?.text).toBe("trigger");
      await waitUntil(() => aborted);
      expect(signal?.aborted).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 30));
      const report = await client.callTool("add", { a: 1, b: 2 });
      expect(report.content[0]?.text).toBe("server-request-responses:0");
    } finally {
      await client.close();
    }
  });
});

describe("mcpToolToAurigaTool structured content", () => {
  it("exposes structuredContent-only results through the MCP adapter", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "tools/call") return { content: [], structuredContent: { count: 2 } };
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const tool = mcpToolToAurigaTool(
      {
        name: "count",
        description: "count items",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: { count: { type: "number" } } },
      },
      client,
      "mock",
    );
    const result = await tool.execute({}, { cwd: "/tmp" });
    expect(result.ok).toBe(true);
    expect(result.output).toBe('{"count":2}');
  });
});

describe("mcpToolToAurigaTool cancellation", () => {
  it("forwards the tool context signal to MCP requests", async () => {
    let seen: McpRequestOptions | undefined;
    const transport = makeFakeTransport((method, _params, options) => {
      if (method === "tools/call") {
        seen = options;
        return { content: [{ type: "text", text: "ok" }] };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const tool = mcpToolToAurigaTool(
      { name: "echo", inputSchema: { type: "object", properties: {} } },
      client,
      "mock",
    );
    const controller = new AbortController();
    const result = await tool.execute({}, { cwd: "/tmp", signal: controller.signal });
    expect(result.ok).toBe(true);
    expect(seen?.signal).toBe(controller.signal);
  });
});

describe("mcpToolToAurigaTool outputSchema validation", () => {
  it("rejects structuredContent that does not match outputSchema", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "tools/call") return { content: [], structuredContent: { count: "two" } };
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const tool = mcpToolToAurigaTool(
      {
        name: "count",
        inputSchema: { type: "object", properties: {} },
        outputSchema: {
          type: "object",
          properties: { count: { type: "number" } },
          required: ["count"],
        },
      },
      client,
      "mock",
    );
    const result = await tool.execute({}, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/structuredContent does not match outputSchema: \$\.count: expected type number/);
    expect(result.output).toBe('{"count":"two"}');
  });

  it("requires structuredContent for a successful result with outputSchema", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "tools/call") return { content: [{ type: "text", text: "plain" }] };
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const tool = mcpToolToAurigaTool(
      { name: "count", inputSchema: {}, outputSchema: { type: "object" } },
      client,
      "mock",
    );
    const result = await tool.execute({}, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/declared outputSchema but returned no structuredContent/);
    expect(result.output).toBe("plain");
  });

  it("does not require structuredContent on an isError result", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "tools/call") {
        return { content: [{ type: "text", text: "failed" }], isError: true };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const tool = mcpToolToAurigaTool(
      { name: "count", inputSchema: {}, outputSchema: { type: "object" } },
      client,
      "mock",
    );
    const result = await tool.execute({}, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("failed");
  });
});

describe("McpClient notifications and resource subscriptions", () => {
  it("subscribes/unsubscribes resources and delivers and unregisters notifications", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "resources/subscribe" || method === "resources/unsubscribe") return {};
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const seen: McpNotification[] = [];
    const off = client.onNotification((notification) => seen.push(notification));

    await client.subscribeResource("file:///notes/readme");
    await client.unsubscribeResource("file:///notes/readme");
    transport.emitNotification({
      jsonrpc: "2.0",
      method: "notifications/resources/updated",
      params: { uri: "file:///notes/readme" },
    });
    expect(transport.calls).toEqual([
      { method: "resources/subscribe", params: { uri: "file:///notes/readme" } },
      { method: "resources/unsubscribe", params: { uri: "file:///notes/readme" } },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe("notifications/resources/updated");

    off();
    transport.emitNotification({
      jsonrpc: "2.0",
      method: "notifications/resources/updated",
      params: { uri: "file:///notes/readme" },
    });
    expect(seen).toHaveLength(1);
  });

  it("isolates a throwing notification listener from the others", () => {
    const transport = makeFakeTransport(() => undefined);
    const client = new McpClient(transport);
    const seen: string[] = [];
    client.onNotification(() => {
      throw new Error("listener failed");
    });
    client.onNotification((notification) => seen.push(notification.method));
    transport.emitNotification({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    expect(seen).toEqual(["notifications/tools/list_changed"]);
  });

  it("delivers stdio server notifications through the client", async () => {
    const transport = new StdioMcpTransport(command, [serverPath], { MCP_MOCK_NOTIFY_ON_CALL: "1" });
    const client = new McpClient(transport);
    try {
      await client.connect();
      const received = new Promise<McpNotification>((resolve) => {
        client.onNotification(resolve);
      });
      await client.callTool("echo", { message: "hi" });
      const notification = await received;
      expect(notification.method).toBe("notifications/resources/updated");
      expect(notification.params).toEqual({ uri: "file:///notes/readme" });
    } finally {
      await client.close();
    }
  });
});

describe("McpClient ping and server-initiated requests", () => {
  it("sends ping and rejects a malformed ping response", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "ping") return {};
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    await expect(client.ping()).resolves.toBeUndefined();
    expect(transport.calls[0]).toEqual({ method: "ping" });

    const malformed = new McpClient(makeFakeTransport(() => undefined));
    await expect(malformed.ping()).rejects.toThrow(/missing result object/);
  });

  it("answers server ping, rejects unknown requests, and delegates custom requests", async () => {
    const transport = makeFakeTransport(() => {
      throw new Error("unexpected client request");
    });
    const client = new McpClient(transport);

    await expect(transport.emitServerRequest({ id: 1, method: "ping" })).resolves.toEqual({ result: {} });
    await expect(transport.emitServerRequest({ id: "a", method: "roots/list" })).resolves.toMatchObject({
      error: { code: -32601 },
    });

    client.setRequestHandler(async (request) => {
      if (request.method === "roots/list") return { result: { roots: [{ uri: "file:///w" }] } };
      const failure = new Error("invalid params") as Error & { code: number };
      failure.code = -32602;
      throw failure;
    });
    await expect(transport.emitServerRequest({ id: 2, method: "roots/list" })).resolves.toEqual({
      result: { roots: [{ uri: "file:///w" }] },
    });
    await expect(
      transport.emitServerRequest({ id: 3, method: "sampling/createMessage" }),
    ).resolves.toEqual({ error: { code: -32602, message: "invalid params" } });
    await expect(transport.emitServerRequest({ id: 4, method: "ping" })).resolves.toEqual({ result: {} });
  });

  it("advertises configured roots and answers roots/list", async () => {
    const roots: McpRoot[] = [{ uri: "file:///workspace", name: "workspace" }];
    const transport = makeFakeTransport((method) => {
      if (method === "initialize") {
        return {
          protocolVersion: "2025-06-18",
          capabilities: {},
          serverInfo: { name: "mock", version: "1.0.0" },
        };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport, { roots });
    await client.connect();
    expect((transport.calls[0]?.params as { capabilities?: unknown }).capabilities).toEqual({
      roots: {},
    });
    await expect(transport.emitServerRequest({ id: 1, method: "roots/list" })).resolves.toEqual({
      result: { roots },
    });
  });

  it("answers server-initiated ping requests over stdio", async () => {
    const transport = new StdioMcpTransport(command, [serverPath], { MCP_MOCK_SERVER_PING_ON_CALL: "1" });
    const client = new McpClient(transport);
    try {
      await client.connect();
      const result = await client.callTool("echo", { message: "hi" });
      expect(result.content[0]?.text).toBe("ping-result:{}");
    } finally {
      await client.close();
    }
  });
});

describe("McpClient completion", () => {
  it("requests prompt argument completions with context arguments", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "completion/complete") {
        return { completion: { values: ["python", "pytorch"], total: 10, hasMore: true } };
      }
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const result = await client.complete(
      { type: "ref/prompt", name: "code_review" },
      { name: "language", value: "py" },
      { framework: "flask" },
    );
    expect(result).toEqual({ values: ["python", "pytorch"], total: 10, hasMore: true });
    expect(transport.calls[0]).toEqual({
      method: "completion/complete",
      params: {
        ref: { type: "ref/prompt", name: "code_review" },
        argument: { name: "language", value: "py" },
        context: { arguments: { framework: "flask" } },
      },
    });
  });

  it("omits empty context and optional result fields for resource completions", async () => {
    const transport = makeFakeTransport((method) => {
      if (method === "completion/complete") return { completion: { values: ["file:///a"] } };
      throw new Error(`unexpected method ${method}`);
    });
    const client = new McpClient(transport);
    const result = await client.complete(
      { type: "ref/resource", uri: "file:///{path}" },
      { name: "path", value: "" },
      {},
    );
    expect(result).toEqual({ values: ["file:///a"] });
    expect(transport.calls[0]).toEqual({
      method: "completion/complete",
      params: {
        ref: { type: "ref/resource", uri: "file:///{path}" },
        argument: { name: "path", value: "" },
      },
    });
  });

  it("rejects malformed completion responses", async () => {
    const missing = new McpClient(makeFakeTransport(() => ({ completion: {} })));
    await expect(
      missing.complete({ type: "ref/prompt", name: "p" }, { name: "a", value: "" }),
    ).rejects.toThrow(/missing completion\.values array/);
    const badValues = new McpClient(makeFakeTransport(() => ({ completion: { values: ["ok", 3] } })));
    await expect(
      badValues.complete({ type: "ref/prompt", name: "p" }, { name: "a", value: "" }),
    ).rejects.toThrow(/completion\.values must contain strings/);
  });
});

describe("loadMcpServer", () => {
  it("connects and registers MCP tools under a namespaced name", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, { name: "mock", command, args: [serverPath] });
    try {
      expect(loaded.serverInfo.name).toBe("mock");
      // 2 tools + 3 resource tools + 2 prompt tools.
      expect(loaded.toolCount).toBe(7);

      const executor = new DefaultToolExecutor(registry, 8000);
      const result = await executor.run(
        { id: "1", name: "mcp__mock__add", arguments: { a: 4, b: 5 } },
        { cwd: "/tmp" },
      );
      expect(result.ok).toBe(true);
      expect(result.output).toBe("9");
    } finally {
      await loaded.client.close();
    }
  });

  it("keeps MCP tools behind the same Tool interface as built-ins", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, { name: "mock", command, args: [serverPath] });
    try {
      const tool = registry.get("mcp__mock__echo");
      expect(tool).toBeDefined();
      // The server name leads the description, so a client can tell where a tool came from.
      expect(tool?.description).toBe("mock: echo the message back");
      expect(tool?.inputSchema).toEqual({ type: "object", properties: { message: { type: "string" } } });
      const result = await mcpToolToAurigaTool(
        { name: "echo", inputSchema: tool?.inputSchema ?? {}, description: "" },
        loaded.client,
        "mock",
      ).execute({ message: "x" }, { cwd: "/tmp" });
      expect(result.ok).toBe(true);
      expect(result.output).toBe("x");
    } finally {
      await loaded.client.close();
    }
  });

  it("never shadows a tool that is already registered", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const taken = {
      name: "mcp__mock__echo",
      description: "built-in",
      inputSchema: {},
      execute: async () => ({ ok: true, output: "mine", truncated: false }),
    };
    host.registerTool(taken);
    const loaded = await loadMcpServer(host, { name: "mock", command, args: [serverPath] });
    try {
      // 1 tool (add) + 3 resource tools + 2 prompt tools; echo is already taken.
      expect(loaded.toolCount).toBe(6);
      expect(registry.get("mcp__mock__echo")).toBe(taken);
    } finally {
      await loaded.client.close();
    }
  });

  it("refreshes MCP tools when the server signals tools/list_changed", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_DYNAMIC_TOOLS: "1" },
    });
    try {
      expect(registry.get("mcp__mock__add")).toBeDefined();
      const executor = new DefaultToolExecutor(registry, 8000);
      const mutation = await executor.run(
        { id: "1", name: "mcp__mock__mutate_tools", arguments: {} },
        { cwd: "/tmp" },
      );
      expect(mutation.ok).toBe(true);
      expect(mutation.output).toBe("mutated");
      await waitUntil(
        () =>
          registry.get("mcp__mock__multiply") !== undefined &&
          registry.get("mcp__mock__add") === undefined &&
          registry.get("mcp__mock__mutate_tools") === undefined,
      );
      expect(registry.get("mcp__mock__echo")?.description).toBe("mock: echo the message back (v2)");
      const multiply = await executor.run(
        { id: "2", name: "mcp__mock__multiply", arguments: { a: 3, b: 4 } },
        { cwd: "/tmp" },
      );
      expect(multiply.ok).toBe(true);
      expect(multiply.output).toBe("12");
    } finally {
      await loaded.client.close();
    }
  });

  it("passes configured roots to an MCP server over stdio", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const roots: McpRoot[] = [{ uri: "file:///workspace", name: "workspace" }];
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_ROOTS_ON_CALL: "1" },
      roots,
    });
    try {
      const result = await loaded.client.callTool("echo", { message: "x" });
      expect(result.content[0]?.text).toBe(`roots-result:${JSON.stringify(roots)}`);
    } finally {
      await loaded.client.close();
    }
  });

  it("builds a file URI root for a working directory", () => {
    expect(mcpRootsForCwd("/workspace/demo")).toEqual([
      { uri: "file:///workspace/demo", name: "demo" },
    ]);
  });

  it("registers resource and prompt tools that reach the same executor", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, { name: "mock", command, args: [serverPath] });
    try {
      const executor = new DefaultToolExecutor(registry, 8000);

      const list = await executor.run(
        { id: "1", name: "mcp__mock__list_resources", arguments: {} },
        { cwd: "/tmp" },
      );
      expect(list.ok).toBe(true);
      expect(list.output).toContain("file:///notes/readme");

      const templates = await executor.run(
        { id: "1b", name: "mcp__mock__list_resource_templates", arguments: {} },
        { cwd: "/tmp" },
      );
      expect(templates.ok).toBe(true);
      expect(templates.output).toContain("file:///notes/{name}");

      const read = await executor.run(
        { id: "2", name: "mcp__mock__read_resource", arguments: { uri: "file:///notes/readme" } },
        { cwd: "/tmp" },
      );
      expect(read.ok).toBe(true);
      expect(read.output).toBe("resource body for file:///notes/readme");

      const get = await executor.run(
        { id: "3", name: "mcp__mock__get_prompt", arguments: { name: "summarize", arguments: { text: "x" } } },
        { cwd: "/tmp" },
      );
      expect(get.ok).toBe(true);
      expect(get.output).toBe("[user] summarize: x");
    } finally {
      await loaded.client.close();
    }
  });

  it("registers resource subscription tools only with resources.subscribe", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_RESOURCE_SUBSCRIBE: "1" },
    });
    try {
      // 2 tools + 3 resource tools + 2 subscription tools + 2 prompt tools.
      expect(loaded.toolCount).toBe(9);
      expect(registry.get("mcp__mock__subscribe_resource")).toBeDefined();
      expect(registry.get("mcp__mock__unsubscribe_resource")).toBeDefined();

      const executor = new DefaultToolExecutor(registry, 8000);
      const subscribed = await executor.run(
        {
          id: "s1",
          name: "mcp__mock__subscribe_resource",
          arguments: { uri: "file:///notes/readme" },
        },
        { cwd: "/tmp" },
      );
      expect(subscribed.ok).toBe(true);
      expect(subscribed.output).toBe("(subscribed file:///notes/readme)");

      const unsubscribed = await executor.run(
        {
          id: "s2",
          name: "mcp__mock__unsubscribe_resource",
          arguments: { uri: "file:///notes/readme" },
        },
        { cwd: "/tmp" },
      );
      expect(unsubscribed.ok).toBe(true);
      expect(unsubscribed.output).toBe("(unsubscribed file:///notes/readme)");
    } finally {
      await loaded.client.close();
    }
  });

  it("registers and executes completion suggestions when the server advertises completions", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_COMPLETIONS: "1" },
    });
    try {
      // 2 tools + 3 resource tools + 2 prompt tools + 1 completion tool.
      expect(loaded.toolCount).toBe(8);
      expect(registry.get("mcp__mock__complete_argument")).toBeDefined();

      const executor = new DefaultToolExecutor(registry, 8000);
      const promptCompletion = await executor.run(
        {
          id: "c1",
          name: "mcp__mock__complete_argument",
          arguments: { refType: "prompt", name: "summarize", argumentName: "text", argumentValue: "py" },
        },
        { cwd: "/tmp" },
      );
      expect(promptCompletion.ok).toBe(true);
      expect(promptCompletion.output).toBe("python\npytorch\n(more completions available; total 7)");

      const resourceCompletion = await executor.run(
        {
          id: "c2",
          name: "mcp__mock__complete_argument",
          arguments: {
            refType: "resource",
            uri: "file:///notes/{name}",
            argumentName: "name",
            argumentValue: "re",
            context: { text: "done" },
          },
        },
        { cwd: "/tmp" },
      );
      expect(resourceCompletion.ok).toBe(true);
      expect(resourceCompletion.output).toContain("readme");
      expect(resourceCompletion.output).toContain("notes");
    } finally {
      await loaded.client.close();
    }
  });

  it("validates completion tool arguments before calling the server", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_COMPLETIONS: "1" },
    });
    try {
      const executor = new DefaultToolExecutor(registry, 8000);
      const badRef = await executor.run(
        {
          id: "c3",
          name: "mcp__mock__complete_argument",
          arguments: { refType: "bogus", argumentName: "a", argumentValue: "" },
        },
        { cwd: "/tmp" },
      );
      expect(badRef.ok).toBe(false);
      expect(badRef.error).toMatch(/refType must be "prompt" or "resource"/);

      const missingName = await executor.run(
        {
          id: "c4",
          name: "mcp__mock__complete_argument",
          arguments: { refType: "prompt", argumentName: "a", argumentValue: "" },
        },
        { cwd: "/tmp" },
      );
      expect(missingName.ok).toBe(false);
      expect(missingName.error).toMatch(/name must be a non-empty string/);
    } finally {
      await loaded.client.close();
    }
  });

  it("skips resource and prompt tools when the server does not advertise them", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_OMIT_CAPABILITIES: "1" },
    });
    try {
      expect(loaded.toolCount).toBe(2);
      expect(registry.get("mcp__mock__list_resources")).toBeUndefined();
      expect(registry.get("mcp__mock__list_resource_templates")).toBeUndefined();
      expect(registry.get("mcp__mock__list_prompts")).toBeUndefined();
      expect(registry.get("mcp__mock__complete_argument")).toBeUndefined();
      expect(registry.get("mcp__mock__subscribe_resource")).toBeUndefined();
    } finally {
      await loaded.client.close();
    }
  });

  it("keeps an env value out of the error when the server cannot start", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const spec = {
      name: "broken",
      command: join(dirname(serverPath), "does-not-exist-auriga-mcp"),
      args: [],
      env: { MCP_TOKEN: "super-secret-value" },
    };
    const failure = await loadMcpServer(host, spec).then(
      () => undefined,
      (err: unknown) => err as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toMatch(/ENOENT/);
    expect(failure?.message).not.toContain("super-secret-value");
  });

  it("honors a per-server timeoutMs through loadMcpServer", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, {
      name: "mock",
      command,
      args: [serverPath],
      env: { MCP_MOCK_CALL_DELAY_MS: "700", MCP_MOCK_DELAY_TOOL: "echo" },
      timeoutMs: 300,
    });
    try {
      const executor = new DefaultToolExecutor(registry, 8000);
      const result = await executor.run(
        { id: "1", name: "mcp__mock__echo", arguments: { message: "x" } },
        { cwd: "/tmp" },
      );
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/timed out after 300ms/);
    } finally {
      await loaded.client.close();
    }
  });

  it("rejects a server name that is not a plain identifier", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    await expect(
      loadMcpServer(host, { name: "../escape", command, args: [serverPath] }),
    ).rejects.toThrow(/invalid MCP server name/);
  });
});
