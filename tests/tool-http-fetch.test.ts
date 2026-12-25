import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { httpFetchTool } from "../src/tools/builtin/http-fetch.js";
import { DangerLevelPermission } from "../src/permission/danger-level.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import type { ToolContext } from "../src/types.js";
import { MemoryBackend } from "./helpers/memory-backend.js";

/**
 * These tests hit a real local HTTP server rather than stubbing fetch: the
 * behaviors being pinned (redirect handling, body capping, timeout) all live in
 * how the response stream is consumed, which a mock would define away.
 */

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/text") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("hello from the server");
      return;
    }
    if (url === "/echo") {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            method: req.method,
            body,
            header: req.headers["x-probe"] ?? null,
            auth: req.headers.authorization ?? null,
          }),
        );
      });
      return;
    }
    if (url === "/big") {
      res.writeHead(200, { "content-type": "text/plain" });
      // Write in chunks so the reader's cap has a chance to cancel early.
      for (let i = 0; i < 40; i++) res.write("0123456789");
      res.end();
      return;
    }
    if (url === "/redirect") {
      res.writeHead(302, { location: "/text" });
      res.end();
      return;
    }
    if (url === "/redirect-303") {
      res.writeHead(303, { location: "/echo" });
      res.end();
      return;
    }
    if (url === "/redirect-cross") {
      res.writeHead(302, { location: `http://localhost:${String(req.socket.localPort)}/echo` });
      res.end();
      return;
    }
    if (url === "/redirect-ftp") {
      res.writeHead(302, { location: "ftp://example.com/x" });
      res.end();
      return;
    }
    if (url === "/redirect-no-location") {
      res.writeHead(302);
      res.end();
      return;
    }
    if (url === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
      return;
    }
    if (url === "/hang") {
      // Never respond; the client's timeout must end the call.
      return;
    }
    res.writeHead(404);
    res.end("nope");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${String(port)}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => { resolve(); }));
});

const ctx: ToolContext = { cwd: "/tmp" };

describe("http_fetch — real requests", () => {
  it("refuses to fetch when the execution backend denies network", async () => {
    const backend = new MemoryBackend({ capabilities: { network: "denied" } });
    const result = await httpFetchTool.execute(
      { url: `${base}/text`, allowPrivate: true },
      { cwd: "/tmp", backend },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/network access is denied/);
  });

  it("refuses to fetch when the execution backend is unavailable", async () => {
    const backend = new MemoryBackend({
      capabilities: { available: false, unavailableReason: "sandbox unavailable on this platform" },
    });
    const result = await httpFetchTool.execute(
      { url: `${base}/text`, allowPrivate: true },
      { cwd: "/tmp", backend },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/sandbox unavailable on this platform/);
  });

  it("still fetches when the execution backend allows network", async () => {
    const backend = new MemoryBackend({ capabilities: { network: "allowed", sandboxed: true } });
    const result = await httpFetchTool.execute(
      { url: `${base}/text`, allowPrivate: true },
      { cwd: "/tmp", backend },
    );
    expect(result.ok).toBe(true);
  });

  it("fetches a body and reports status plus content type", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/text`, allowPrivate: true }, ctx);
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as { status: number; body: string; contentType: string };
    expect(payload.status).toBe(200);
    expect(payload.body).toBe("hello from the server");
    expect(payload.contentType).toContain("text/plain");
  });

  it("sends a method, body and headers", async () => {
    const result = await httpFetchTool.execute(
      { url: `${base}/echo`, method: "POST", body: "payload", headers: { "x-probe": "on" }, allowPrivate: true },
      ctx,
    );
    const payload = JSON.parse(result.output) as { body: string };
    const echoed = JSON.parse(payload.body) as { method: string; body: string; header: string };
    expect(echoed.method).toBe("POST");
    expect(echoed.body).toBe("payload");
    expect(echoed.header).toBe("on");
  });

  it("does not follow a redirect, reports the location instead", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/redirect`, allowPrivate: true }, ctx);
    const payload = JSON.parse(result.output) as { status: number; redirect: boolean; location: string; body: string };
    expect(payload.status).toBe(302);
    expect(payload.redirect).toBe(true);
    expect(payload.location).toBe("/text");
    expect(payload.body).toBe("");
  });

  it("follows a redirect when asked and reports the final url", async () => {
    const result = await httpFetchTool.execute(
      { url: `${base}/redirect`, followRedirects: true, allowPrivate: true },
      ctx,
    );
    const payload = JSON.parse(result.output) as {
      status: number;
      body: string;
      finalUrl: string;
      redirects: number;
    };
    expect(payload.status).toBe(200);
    expect(payload.body).toBe("hello from the server");
    expect(payload.redirects).toBe(1);
    expect(payload.finalUrl).toBe(`${base}/text`);
  });

  it("drops credential headers when a hop crosses origins", async () => {
    // 127.0.0.1 and localhost are different origins despite reaching the same
    // socket, which is exactly the case the strip exists for.
    const result = await httpFetchTool.execute(
      {
        url: `${base}/redirect-cross`,
        headers: { authorization: "Bearer secret", "x-probe": "kept" },
        followRedirects: true,
        allowPrivate: true,
      },
      ctx,
    );
    const payload = JSON.parse(result.output) as { body: string };
    const echoed = JSON.parse(payload.body) as {
      method: string;
      header: string | null;
      auth: string | null;
    };
    // The probe header survives; the bearer token does not travel cross-origin.
    expect(echoed.header).toBe("kept");
    expect(echoed.auth).toBeNull();
  });

  it("downgrades a 303 to GET and drops the body", async () => {
    const result = await httpFetchTool.execute(
      {
        url: `${base}/redirect-303`,
        method: "POST",
        body: "payload",
        followRedirects: true,
        allowPrivate: true,
      },
      ctx,
    );
    const payload = JSON.parse(result.output) as { status: number; body: string };
    const echoed = JSON.parse(payload.body) as { method: string; body: string };
    expect(payload.status).toBe(200);
    expect(echoed.method).toBe("GET");
    expect(echoed.body).toBe("");
  });

  it("stops a redirect loop at the hop budget", async () => {
    const result = await httpFetchTool.execute(
      { url: `${base}/loop`, followRedirects: true, allowPrivate: true },
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("too many redirects");
  });

  it("refuses a redirect to a non-http protocol", async () => {
    const result = await httpFetchTool.execute(
      { url: `${base}/redirect-ftp`, followRedirects: true, allowPrivate: true },
      ctx,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("redirect protocol not allowed");
  });

  it("hands back a 3xx that carries no location", async () => {
    const result = await httpFetchTool.execute(
      { url: `${base}/redirect-no-location`, followRedirects: true, allowPrivate: true },
      ctx,
    );
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.output) as { status: number; redirect: boolean; location: string | null };
    expect(payload.status).toBe(302);
    expect(payload.redirect).toBe(true);
    expect(payload.location).toBeNull();
  });

  it("caps the body while reading and says so", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/big`, maxBodyChars: 50, allowPrivate: true }, ctx);
    const payload = JSON.parse(result.output) as { body: string; bodyTruncated: boolean };
    expect(payload.body.length).toBe(50);
    expect(payload.bodyTruncated).toBe(true);
  });

  it("times out instead of hanging", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/hang`, timeoutMs: 300, allowPrivate: true }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("timed out");
  });
});

describe("http_fetch — refusals before any socket", () => {
  it("refuses a non-http protocol", async () => {
    const result = await httpFetchTool.execute({ url: "file:///etc/passwd" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("protocol not allowed");
  });

  it("refuses a relative url", async () => {
    const result = await httpFetchTool.execute({ url: "/just/a/path" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("not absolute");
  });

  it("refuses a method outside the allowlist", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/text`, method: "TRACE" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("method not allowed");
  });

  it("refuses non-string header values", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/text`, headers: { "x-num": 1 }, allowPrivate: true }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("must be a string");
  });
});

describe("http_fetch — internal targets refused by default", () => {
  it("refuses a loopback target unless allowPrivate is set", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/text` }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("internal or private address");
  });

  it("refuses a decimal-encoded loopback address", async () => {
    // 2130706433 is 127.0.0.1 spelled without dots.
    const result = await httpFetchTool.execute({ url: "http://2130706433/text" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("internal or private address");
  });

  it("refuses a wildcard-DNS host that encodes an IP", async () => {
    const result = await httpFetchTool.execute({ url: "http://127.0.0.1.nip.io/text" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("internal or private address");
  });

  it("rejects a non-boolean allowPrivate", async () => {
    const result = await httpFetchTool.execute({ url: `${base}/text`, allowPrivate: "yes" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("allowPrivate must be a boolean");
  });
});

describe("http_fetch — through the executor and registration path", () => {
  it("runs via DefaultToolExecutor with the declared output contract satisfied", async () => {
    const registry = new MapToolRegistry();
    registry.register(httpFetchTool);
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(3));
    const result = await executor.run({ id: "1", name: "http_fetch", arguments: { url: `${base}/text`, allowPrivate: true } }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output).toContain("hello from the server");
  });

  it("declares D3 so a low danger-level ceiling blocks it", async () => {
    const registry = new MapToolRegistry();
    registry.register(httpFetchTool);
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(1));
    const result = await executor.run({ id: "1", name: "http_fetch", arguments: { url: `${base}/text`, allowPrivate: true } }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("danger level 3");
  });
});
