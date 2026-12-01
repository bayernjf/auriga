import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { McpClient } from "../src/mcp/client.js";
import { StdioMcpTransport } from "../src/mcp/stdio.js";
import { mcpResultToToolResult, mcpToolToAurigaTool } from "../src/mcp/adapter.js";
import { loadMcpServer } from "../src/mcp/load.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { MapPluginHost } from "../src/plugin/host.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";

const serverPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
const command = process.execPath;

function makeClient(): McpClient {
  return new McpClient(new StdioMcpTransport(command, [serverPath]));
}

describe("McpClient over stdio", () => {
  it("connects, lists tools and calls them", async () => {
    const client = makeClient();
    try {
      const info = await client.connect();
      expect(info.name).toBe("mock");
      expect(info.version).toBe("1.0.0");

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
});

describe("loadMcpServer", () => {
  it("connects and registers MCP tools into the plugin host", async () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const loaded = await loadMcpServer(host, command, [serverPath]);
    try {
      expect(loaded.serverInfo.name).toBe("mock");
      expect(loaded.toolCount).toBe(2);

      const executor = new DefaultToolExecutor(registry, 8000);
      const result = await executor.run(
        { id: "1", name: "add", arguments: { a: 4, b: 5 } },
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
    const loaded = await loadMcpServer(host, command, [serverPath]);
    try {
      const tool = registry.get("echo");
      expect(tool).toBeDefined();
      expect(tool?.inputSchema).toEqual({ type: "object", properties: { message: { type: "string" } } });
      const result = await mcpToolToAurigaTool(
        { name: "echo", inputSchema: tool?.inputSchema ?? {}, description: "" },
        loaded.client,
      ).execute({ message: "x" }, { cwd: "/tmp" });
      expect(result.ok).toBe(true);
      expect(result.output).toBe("x");
    } finally {
      await loaded.client.close();
    }
  });
});
