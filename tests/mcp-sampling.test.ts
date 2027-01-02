import { describe, expect, it, vi } from "vitest";
import { McpClient } from "../src/mcp/client.js";
import { StdioMcpTransport, type McpTransport } from "../src/mcp/stdio.js";
import { MapPluginHost } from "../src/plugin/host.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { loadMcpServer } from "../src/mcp/load.js";
import {
  McpSamplingRequestError,
  createModelSamplingHandler,
  parseSamplingRequest,
  validateSamplingResult,
} from "../src/mcp/sampling.js";
import type { McpSamplingHandler, McpSamplingRequest, McpServerRequest, McpServerRequestHandler } from "../src/mcp/types.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message, TokenUsage, Tool } from "../src/types.js";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
const command = process.execPath;

function makeFakeTransport(respond: (method: string, params?: unknown) => unknown) {
  let onRequest: McpServerRequestHandler | undefined;
  const calls: Array<{ method: string; params?: unknown }> = [];
  const transport: McpTransport = {
    start: async () => {},
    close: async () => {},
    request: async (method, params) => {
      calls.push(params === undefined ? { method } : { method, params });
      return respond(method, params);
    },
    notify: async () => {},
    setNotificationHandler: () => {},
    setRequestHandler: (handler) => {
      onRequest = handler;
    },
  };
  return {
    transport,
    calls,
    emitServerRequest: (request: McpServerRequest) =>
      onRequest!(request, { signal: new AbortController().signal }) as Promise<{ result?: unknown; error?: { code: number; message: string } }>,
  };
}

const initResult = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  serverInfo: { name: "mock", version: "1.0.0" },
};

const validParams = {
  messages: [{ role: "user", content: { type: "text", text: "hello" } }],
  systemPrompt: "be brief",
  maxTokens: 32,
  temperature: 0.2,
  stopSequences: ["END"],
  modelPreferences: { hints: [{ name: "x" }] },
};

describe("parseSamplingRequest", () => {
  it("normalizes text messages and optional fields", () => {
    expect(parseSamplingRequest(validParams)).toEqual({
      messages: [{ role: "user", content: { type: "text", text: "hello" } }],
      maxTokens: 32,
      systemPrompt: "be brief",
      temperature: 0.2,
      stopSequences: ["END"],
      modelPreferences: { hints: [{ name: "x" }] },
    });
    const arrayContent = parseSamplingRequest({
      messages: [{ role: "assistant", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }],
      maxTokens: 4,
    });
    expect(arrayContent.messages[0]?.content).toEqual([
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ]);
  });

  it("rejects unsupported or malformed requests explicitly", () => {
    expect(() => parseSamplingRequest(undefined)).toThrow(McpSamplingRequestError);
    expect(() => parseSamplingRequest({ messages: [], maxTokens: 1 })).toThrow(/messages must be a non-empty array/);
    expect(() =>
      parseSamplingRequest({ messages: [{ role: "user", content: { type: "image", data: "x" } }], maxTokens: 1 }),
    ).toThrow(/only text content blocks/);
    expect(() => parseSamplingRequest({ messages: validParams.messages, maxTokens: 0 })).toThrow(/maxTokens/);
    expect(() =>
      parseSamplingRequest({ ...validParams, tools: [{ name: "x", inputSchema: {} }] }),
    ).toThrow(/sampling tools are not supported/);
    expect(() => parseSamplingRequest({ ...validParams, toolChoice: { mode: "auto" } })).toThrow(/toolChoice/);
    expect(() => parseSamplingRequest({ ...validParams, temperature: Number.NaN })).toThrow(/temperature/);
  });
});

describe("validateSamplingResult", () => {
  it("accepts a complete assistant text result and rejects bad shapes", () => {
    const result = { role: "assistant", content: { type: "text", text: "hi" }, model: "m", stopReason: "endTurn" };
    expect(validateSamplingResult(result)).toEqual(result);
    expect(() => validateSamplingResult({ role: "user", content: { type: "text", text: "x" }, model: "m" })).toThrow(/role/);
    expect(() => validateSamplingResult({ role: "assistant", content: { type: "image" }, model: "m" })).toThrow(/text block/);
    expect(() => validateSamplingResult({ role: "assistant", content: { type: "text", text: "x" }, model: "" })).toThrow(/model/);
  });
});

describe("createModelSamplingHandler", () => {
  it("forwards system/messages to the model without tools and reports usage/audit/feature", async () => {
    const seen: { messages?: Message[]; tools?: Tool[]; signal?: AbortSignal | undefined; feature?: string | undefined } = {};
    const usage: TokenUsage = { promptTokens: 10, completionTokens: 2, totalTokens: 12 };
    const adapter: ModelAdapter = {
      feature: undefined,
      lastUsage: usage,
      lastModel: "mock-model",
      drainAuditEvents: () => [{ type: "model_switch", from: "a", to: "b", reason: "500" }],
      generate: async (messages, tools, signal) => {
        seen.messages = messages;
        seen.tools = tools;
        seen.signal = signal;
        seen.feature = adapter.feature;
        return { role: "assistant", content: "answer", finishReason: "length" };
      },
    };
    const onUsage = vi.fn();
    const onSwitchEvents = vi.fn();
    const handler = createModelSamplingHandler({ model: adapter, onUsage, onSwitchEvents });
    const controller = new AbortController();
    const result = await handler(parseSamplingRequest(validParams), { signal: controller.signal });
    expect(result).toEqual({
      role: "assistant",
      content: { type: "text", text: "answer" },
      model: "mock-model",
      stopReason: "maxTokens",
    });
    expect(seen.messages).toEqual([
      { role: "system", content: "be brief" },
      { role: "user", content: "hello" },
    ]);
    expect(seen.tools).toEqual([]);
    expect(seen.signal).toBe(controller.signal);
    expect(seen.feature).toBe("mcp-sampling");
    expect(adapter.feature).toBeUndefined();
    expect(onUsage).toHaveBeenCalledWith({ model: "mock-model", usage });
    expect(onSwitchEvents).toHaveBeenCalledWith([{ type: "model_switch", from: "a", to: "b", reason: "500" }]);
  });

  it("enforces the per-session request budget and honours cancellation", async () => {
    const adapter: ModelAdapter = {
      generate: async () => ({ role: "assistant", content: "ok" }),
    };
    const handler = createModelSamplingHandler({ model: adapter, maxRequests: 2 });
    const request = parseSamplingRequest({ messages: [{ role: "user", content: { type: "text", text: "x" } }], maxTokens: 4 });
    const signal = new AbortController().signal;
    await expect(handler(request, { signal })).resolves.toMatchObject({ content: { text: "ok" } });
    await expect(handler(request, { signal })).resolves.toMatchObject({ content: { text: "ok" } });
    await expect(handler(request, { signal })).rejects.toThrow(/limit reached \(2 per session\)/);
    const aborted = new AbortController();
    aborted.abort("stop");
    await expect(createModelSamplingHandler({ model: adapter })(request, { signal: aborted.signal })).rejects.toThrow(
      /cancelled/,
    );
  });
});

describe("McpClient sampling handler", () => {
  it("advertises sampling only when a handler is configured and answers legacy requests", async () => {
    const seen: McpSamplingRequest[] = [];
    const handler: McpSamplingHandler = async (request) => {
      seen.push(request);
      return { role: "assistant", content: { type: "text", text: "sampled" }, model: "m1", stopReason: "endTurn" };
    };
    const transport = makeFakeTransport((method) => {
      if (method === "initialize") return initResult;
      throw new Error(`unexpected ${method}`);
    });
    const client = new McpClient(transport.transport, { sampling: handler });
    await client.connect();
    expect((transport.calls[0]?.params as { capabilities?: unknown }).capabilities).toEqual({ sampling: {} });
    const ok = await transport.emitServerRequest({ id: 1, method: "sampling/createMessage", params: validParams });
    expect(ok.result).toEqual({
      role: "assistant",
      content: { type: "text", text: "sampled" },
      model: "m1",
      stopReason: "endTurn",
    });
    expect(seen[0]).toMatchObject({ maxTokens: 32, systemPrompt: "be brief" });

    const bad = await transport.emitServerRequest({ id: 2, method: "sampling/createMessage", params: { messages: [], maxTokens: 1 } });
    expect(bad.error).toMatchObject({ code: -32602 });
    expect(seen).toHaveLength(1);

    const noHandler = makeFakeTransport((method) => (method === "initialize" ? initResult : {}));
    const plain = new McpClient(noHandler.transport);
    await plain.connect();
    expect((noHandler.calls[0]?.params as { capabilities?: unknown }).capabilities).toEqual({});
    const refused = await noHandler.emitServerRequest({ id: 3, method: "sampling/createMessage", params: validParams });
    expect(refused.error).toMatchObject({ code: -32601 });
  });

  it("handles a stdio server-initiated sampling request end to end", async () => {
    const adapter: ModelAdapter = {
      lastModel: "mock-model",
      lastUsage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
      generate: async (messages) => ({ role: "assistant", content: `reply:${messages.at(-1)?.content ?? ""}` }),
    };
    const transport = new StdioMcpTransport(command, [serverPath], { MCP_MOCK_SAMPLING_ON_CALL: "1" });
    const client = new McpClient(transport, { sampling: createModelSamplingHandler({ model: adapter }) });
    try {
      await client.connect();
      const result = await client.callTool("echo", { message: "hi" });
      expect(result.content[0]?.text).toBe("sampling:reply:sample:hi|model=mock-model|role=assistant|stop=endTurn");
    } finally {
      await client.close();
    }
  });

  it("loadMcpServer forwards the configured sampling handler", async () => {
    const handler = vi.fn<McpSamplingHandler>(async () => ({
      role: "assistant",
      content: { type: "text", text: "via load" },
      model: "m2",
    }));
    const host = new MapPluginHost(new MapToolRegistry());
    const loaded = await loadMcpServer(
      host,
      { name: "mock", command, args: [serverPath], env: { MCP_MOCK_SAMPLING_ON_CALL: "1" } },
      { sampling: handler },
    );
    try {
      const result = await loaded.client.callTool("echo", { message: "yo" });
      expect(result.content[0]?.text).toBe("sampling:via load|model=m2|role=assistant|stop=undefined");
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      await loaded.client.close();
    }
  });
});
