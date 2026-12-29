import { describe, expect, it, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadMcpConfig, parseMcpConfig } from "../src/mcp/config.js";

const dirs: string[] = [];

function writeConfig(body: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-mcp-config-"));
  dirs.push(dir);
  const path = join(dir, "mcp.json");
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("parseMcpConfig", () => {
  it("reads stdio servers with args and env", () => {
    const entries = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          fs: { command: "/path/to/server", args: ["--stdio"], env: { API_KEY: "secret-value" } },
          plain: { command: "server" },
        },
      }),
    );
    expect(entries).toEqual([
      { name: "fs", command: "/path/to/server", args: ["--stdio"], env: { API_KEY: "secret-value" } },
      { name: "plain", command: "server", args: [] },
    ]);
  });

  it("reads a Streamable HTTP server with headers", () => {
    const entries = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          web: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer tok" } },
        },
      }),
    );
    expect(entries).toEqual([
      { name: "web", url: "https://example.com/mcp", headers: { Authorization: "Bearer tok" } },
    ]);
  });

  it("accepts a bare url as Streamable HTTP", () => {
    const entries = parseMcpConfig(
      JSON.stringify({ mcpServers: { web: { url: "https://example.com/mcp" } } }),
    );
    expect(entries).toEqual([{ name: "web", url: "https://example.com/mcp" }]);
  });

  it("reads a legacy SSE server with headers", () => {
    const entries = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          legacy: { type: "sse", url: "https://example.com/sse", headers: { Authorization: "Bearer tok" } },
        },
      }),
    );
    expect(entries).toEqual([
      {
        name: "legacy",
        url: "https://example.com/sse",
        transport: "sse",
        headers: { Authorization: "Bearer tok" },
      },
    ]);
  });

  it("reads per-server timeoutMs for stdio and HTTP/SSE", () => {
    const entries = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          fs: { command: "/path/to/server", timeoutMs: 5000 },
          web: { type: "http", url: "https://example.com/mcp", timeoutMs: 12000 },
          legacy: { type: "sse", url: "https://example.com/sse", timeoutMs: 9000 },
        },
      }),
    );
    expect(entries).toEqual([
      { name: "fs", command: "/path/to/server", args: [], timeoutMs: 5000 },
      { name: "web", url: "https://example.com/mcp", timeoutMs: 12000 },
      { name: "legacy", url: "https://example.com/sse", transport: "sse", timeoutMs: 9000 },
    ]);
  });

  it("refuses an invalid timeoutMs", () => {
    for (const timeoutMs of [0, -1, 1.5, "1000", null]) {
      expect(() =>
        parseMcpConfig(JSON.stringify({ mcpServers: { fs: { command: "s", timeoutMs } } })),
      ).toThrow(/invalid "timeoutMs"/);
    }
  });

  it("refuses an unsupported transport type", () => {
    expect(() =>
      parseMcpConfig(JSON.stringify({ mcpServers: { fs: { type: "websocket", url: "https://x" } } })),
    ).toThrow(/unsupported type "websocket"/);
    expect(() =>
      parseMcpConfig(JSON.stringify({ mcpServers: { fs: { type: "sse", headers: {} } } })),
    ).toThrow(/needs an "url"/);
  });

  it("refuses a server that mixes command and url", () => {
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { fs: { command: "s", url: "https://x" } } }))).toThrow(
      /cannot mix "command" and "url"/,
    );
    expect(() =>
      parseMcpConfig(JSON.stringify({ mcpServers: { fs: { type: "http", url: "https://x", command: "s" } } })),
    ).toThrow(/cannot mix "command" and "url"/);
  });

  it("refuses a server name outside the allowed charset", () => {
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { "bad name": { command: "s" } } }))).toThrow(
      /invalid MCP server name/,
    );
  });

  it("refuses a malformed document", () => {
    expect(() => parseMcpConfig("not json")).toThrow(/not valid JSON/);
    expect(() => parseMcpConfig("[]")).toThrow(/expected an object/);
    expect(() => parseMcpConfig(JSON.stringify({ servers: {} }))).toThrow(/mcpServers/);
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { fs: { args: [] } } }))).toThrow(/needs a "command"/);
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { fs: { command: "s", args: [1] } } }))).toThrow(
      /non-string "args"/,
    );
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { fs: { command: "s", env: { A: 1 } } } }))).toThrow(
      /non-string "env"/,
    );
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { fs: { type: "http" } } }))).toThrow(/needs an "url"/);
    expect(() => parseMcpConfig(JSON.stringify({ mcpServers: { fs: { url: "https://x", headers: { A: 1 } } } }))).toThrow(
      /non-string "headers"/,
    );
  });
});

describe("loadMcpConfig", () => {
  it("lets a later file override an earlier server of the same name", () => {
    const first = writeConfig({ mcpServers: { fs: { command: "old" }, other: { command: "keep" } } });
    const second = writeConfig({ mcpServers: { fs: { command: "new", args: ["--stdio"] } } });
    const entries = loadMcpConfig([first, second]);
    expect(entries.map((entry) => entry.name).sort()).toEqual(["fs", "other"]);
    expect(entries.find((entry) => entry.name === "fs")).toEqual({
      name: "fs",
      command: "new",
      args: ["--stdio"],
    });
  });

  it("reports a file it cannot read", () => {
    expect(() => loadMcpConfig([join(tmpdir(), "auriga-mcp-missing.json")])).toThrow(/not readable/);
  });
});
