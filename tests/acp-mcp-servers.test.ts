import { describe, expect, it } from "vitest";
import type { McpServer } from "@agentclientprotocol/sdk";
import { mcpSpecsFrom } from "../src/host/acp/server.js";

describe("mcpSpecsFrom", () => {
  it("converts ACP stdio entries with name/value env pairs", () => {
    const servers = [
      {
        name: "local",
        command: "/usr/bin/node",
        args: ["server.js"],
        env: [{ name: "TOKEN", value: "secret" }],
      },
    ] as unknown as McpServer[];
    expect(mcpSpecsFrom(servers)).toEqual([
      { name: "local", command: "/usr/bin/node", args: ["server.js"], env: { TOKEN: "secret" } },
    ]);
  });

  it("accepts Streamable HTTP entries and converts headers", () => {
    const servers = [
      {
        type: "http",
        name: "remote",
        url: "https://example.com/mcp",
        headers: [{ name: "Authorization", value: "Bearer tok" }],
      },
    ] as unknown as McpServer[];
    expect(mcpSpecsFrom(servers)).toEqual([
      {
        name: "remote",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer tok" },
      },
    ]);
  });

  it("allows an HTTP server without headers", () => {
    const servers = [{ type: "http", name: "remote", url: "https://example.com/mcp", headers: [] }] as unknown as McpServer[];
    expect(mcpSpecsFrom(servers)).toEqual([{ name: "remote", url: "https://example.com/mcp" }]);
  });

  it("rejects legacy SSE and malformed HTTP entries with invalid params", () => {
    const sse = [{ type: "sse", name: "remote", url: "https://example.com/mcp", headers: [] }] as unknown as McpServer[];
    expect(() => mcpSpecsFrom(sse)).toThrow(/legacy SSE/);
    const missingUrl = [{ type: "http", name: "remote", headers: [] }] as unknown as McpServer[];
    expect(() => mcpSpecsFrom(missingUrl)).toThrow(/needs a name and a url/);
    const badHeader = [{ type: "http", name: "remote", url: "https://x", headers: [{ name: "A" }] }] as unknown as McpServer[];
    expect(() => mcpSpecsFrom(badHeader)).toThrow(/header entry needs a name and a value/);
    expect(() => mcpSpecsFrom([{ name: "x", command: "c", args: [], env: [{ name: "A" }] }] as unknown as McpServer[])).toThrow(/env entry needs a name and a value/);
  });
});
