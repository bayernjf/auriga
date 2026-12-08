import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The source product pins one behaviour here that the main http_fetch suite
 * cannot: a redirect that lands on an internal address is refused *before* the
 * second request goes out (agent-world `engine.http.test.ts`, "refuses a
 * redirect that lands on an internal address").
 *
 * That suite mocked `fetch`, so the first hop never touched a socket. Auriga
 * writes its own request layer, so the first hop has to reach a real server
 * while still being judged public. The only honest way to arrange that is to
 * wrap the guard: a hostname this test names answers with a loopback pin, and
 * every other target keeps the shipped check. The redirect destination below
 * therefore goes through the real code — nothing about the refusal is stubbed.
 */
vi.mock("../src/net/ssrf.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/net/ssrf.js")>();
  return {
    ...actual,
    resolveOutboundTarget: async (url: URL, allowPrivate: boolean) => {
      if (url.hostname === "public.example") {
        return { ok: true, pin: { address: "127.0.0.1", family: 4 } };
      }
      return actual.resolveOutboundTarget(url, allowPrivate);
    },
  };
});

let server: Server;
let hits = 0;
let port = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    hits++;
    if (req.url === "/to-metadata") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }
    if (req.url === "/leak") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("leaked");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => { resolve(); }));
});

describe("http_fetch — redirect target guard", () => {
  it("refuses a redirect into the cloud metadata range before sending the second request", async () => {
    const { httpFetchTool } = await import("../src/tools/builtin/http-fetch.js");
    hits = 0;
    const result = await httpFetchTool.execute(
      { url: `http://public.example:${String(port)}/to-metadata`, followRedirects: true },
      { cwd: "/tmp" },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("redirect target is internal or private");
    // Only the first hop reached the server; the internal one never did.
    expect(hits).toBe(1);
  });
});
