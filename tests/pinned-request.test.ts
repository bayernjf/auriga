import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PinnedRequestError, pinnedRequest } from "../src/net/pinned-request.js";

/**
 * The point of pinning is that the socket goes to the address that was
 * checked, even when the name says otherwise. The decisive test therefore
 * requests an **unresolvable hostname** with a pin: if the connection
 * succeeds, the pin was honoured; if the transport had fallen back to DNS,
 * it could not.
 */

let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/big") {
      for (let i = 0; i < 20; i++) res.write("0123456789");
      res.end();
      return;
    }
    if (req.url === "/hang") return;
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/ok" });
      res.end("ignored body");
      return;
    }
    if (req.url === "/echo") {
      let body = "";
      req.on("data", (c: Buffer) => {
        body += c.toString("utf8");
      });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ method: req.method, body, host: req.headers.host }));
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => { resolve(); }));
});

const base = (host: string): URL => new URL(`http://${host}:${String(port)}`);

describe("pinnedRequest — connection pinning", () => {
  it("connects to the pinned address even when the hostname cannot resolve", async () => {
    const res = await pinnedRequest(base("rebind-test.invalid-tld.test"), {
      method: "GET",
      headers: {},
      timeoutMs: 5_000,
      maxBodyChars: 1_000,
      pin: { address: "127.0.0.1", family: 4 },
    });
    expect(res.status).toBe(200);
    expect(res.body).toBe("ok");
  });

  it("keeps the hostname in the Host header rather than the pinned IP", async () => {
    const echo = await pinnedRequest(new URL(`http://rebind-test.invalid-tld.test:${String(port)}/echo`), {
      method: "GET",
      headers: {},
      timeoutMs: 5_000,
      maxBodyChars: 1_000,
      pin: { address: "127.0.0.1", family: 4 },
    });
    const parsed = JSON.parse(echo.body) as { host: string };
    expect(parsed.host).toBe(`rebind-test.invalid-tld.test:${String(port)}`);
  });

  it("connects to whatever the pin names, not to a name-based guess", async () => {
    // Same hostname as the passing case, different pinned address. If the
    // transport were resolving the name itself (or ignoring the pin), both
    // calls would land on the listening socket and this would succeed.
    await expect(
      pinnedRequest(base("rebind-test.invalid-tld.test"), {
        method: "GET",
        headers: {},
        timeoutMs: 500,
        maxBodyChars: 1_000,
        pin: { address: "127.0.0.2", family: 4 },
      }),
    ).rejects.toSatisfy((e: unknown) => {
      // On macOS 127.0.0.2 is a reachable loopback alias with nothing
      // listening, so the failure surfaces as our own timeout rather than
      // ECONNREFUSED. Either outcome is the point: it did not land on the
      // server that is listening on 127.0.0.1.
      const msg = e instanceof Error ? e.message : "";
      return /ECONNREFUSED|EHOSTUNREACH|EADDRNOTAVAIL/.test(msg) ||
        (e instanceof PinnedRequestError && e.kind === "timeout");
    });
  });
});

describe("pinnedRequest — response handling", () => {
  it("caps the body and reports it", async () => {
    const res = await pinnedRequest(new URL(`http://127.0.0.1:${String(port)}/big`), {
      method: "GET",
      headers: {},
      timeoutMs: 5_000,
      maxBodyChars: 30,
    });
    expect(res.body.length).toBe(30);
    expect(res.bodyTruncated).toBe(true);
  });

  it("skips the body for statuses the caller does not want", async () => {
    const res = await pinnedRequest(new URL(`http://127.0.0.1:${String(port)}/redirect`), {
      method: "GET",
      headers: {},
      timeoutMs: 5_000,
      maxBodyChars: 1_000,
      skipBodyWhen: status => status >= 300 && status < 400,
    });
    expect(res.status).toBe(302);
    expect(res.body).toBe("");
    expect(res.headers["location"]).toBe("/ok");
  });

  it("sends a body and headers", async () => {
    const res = await pinnedRequest(new URL(`http://127.0.0.1:${String(port)}/echo`), {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello",
      timeoutMs: 5_000,
      maxBodyChars: 1_000,
    });
    const parsed = JSON.parse(res.body) as { method: string; body: string };
    expect(parsed.method).toBe("POST");
    expect(parsed.body).toBe("hello");
  });
});

describe("pinnedRequest — cancellation", () => {
  it("times out with a distinguishable error kind", async () => {
    await expect(
      pinnedRequest(new URL(`http://127.0.0.1:${String(port)}/hang`), {
        method: "GET",
        headers: {},
        timeoutMs: 200,
        maxBodyChars: 1_000,
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof PinnedRequestError && e.kind === "timeout");
  });

  it("aborts when the caller's signal fires", async () => {
    const controller = new AbortController();
    const pending = pinnedRequest(new URL(`http://127.0.0.1:${String(port)}/hang`), {
      method: "GET",
      headers: {},
      timeoutMs: 5_000,
      maxBodyChars: 1_000,
      signal: controller.signal,
    });
    setTimeout(() => { controller.abort(); }, 50);
    await expect(pending).rejects.toSatisfy((e: unknown) => e instanceof PinnedRequestError && e.kind === "aborted");
  });
});
