import { describe, expect, it, vi } from "vitest";
import {
  allowPrivateNetwork,
  checkOutboundUrl,
  hostIsInternal,
  ipv4IsInternal,
  ipv6IsInternal,
  literalHostIsInternal,
} from "../src/net/ssrf.js";

describe("ipv4IsInternal", () => {
  it("refuses the internal ranges", () => {
    for (const ip of [
      "0.0.0.1",
      "10.1.2.3",
      "127.0.0.1",
      "100.64.5.9", // CGN
      "169.254.169.254", // cloud metadata
      "172.16.0.1",
      "192.0.2.5",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
    ]) {
      expect(ipv4IsInternal(ip)).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.2.3.4", "203.0.113.9", "172.32.0.1"]) {
      expect(ipv4IsInternal(ip)).toBe(false);
    }
  });

  it("fails closed on malformed input", () => {
    expect(ipv4IsInternal("not-an-ip")).toBe(true);
    expect(ipv4IsInternal("1.2.3")).toBe(true);
    expect(ipv4IsInternal("1.2.3.256")).toBe(true);
  });
});

describe("ipv6IsInternal", () => {
  it("refuses loopback, unspecified and local ranges", () => {
    for (const ip of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff00::1", "2001:db8::5", "2001:0:1::1"]) {
      expect(ipv6IsInternal(ip)).toBe(true);
    }
  });

  it("refuses IPv4-mapped addresses that point internal", () => {
    expect(ipv6IsInternal("::ffff:127.0.0.1")).toBe(true);
    expect(ipv6IsInternal("::ffff:7f00:1")).toBe(true); // same address in hex
    expect(ipv6IsInternal("64:ff9b::7f00:1")).toBe(true); // NAT64 -> 127.0.0.1
  });

  it("allows a public IPv6 address", () => {
    expect(ipv6IsInternal("2001:4860:4860::8888")).toBe(false);
    expect(ipv6IsInternal("::ffff:8.8.8.8")).toBe(false);
  });

  it("fails closed on garbage", () => {
    expect(ipv6IsInternal("2001:zz::1")).toBe(true);
  });
});

describe("literalHostIsInternal", () => {
  it("refuses localhost-style names and IP encodings", () => {
    for (const host of [
      "localhost",
      "api.localhost",
      "foo.local",
      "metadata.google.internal",
      "2130706433", // decimal 127.0.0.1
      "0x7f000001", // hex 127.0.0.1
      "127.0.0.1.nip.io",
      "10.1.2.3.sslip.io",
      "127.0.0.1",
      "::1",
    ]) {
      expect(literalHostIsInternal(host)).toBe(true);
    }
  });

  it("allows an ordinary public hostname", () => {
    expect(literalHostIsInternal("example.com")).toBe(false);
    expect(literalHostIsInternal("8.8.8.8")).toBe(false);
  });
});

describe("hostIsInternal", () => {
  it("treats an unresolvable name as internal (cannot tell is not safe)", async () => {
    await expect(hostIsInternal("no-such-host.invalid-tld-for-test")).resolves.toBe(true);
  });

  it("evaluates an IP literal without DNS", async () => {
    await expect(hostIsInternal("10.0.0.5")).resolves.toBe(true);
    await expect(hostIsInternal("8.8.8.8")).resolves.toBe(false);
  });
});

describe("checkOutboundUrl", () => {
  it("refuses a non-http protocol", async () => {
    const verdict = await checkOutboundUrl(new URL("file:///etc/passwd"), true);
    expect(verdict).toEqual({ ok: false, reason: "protocol" });
  });

  it("refuses a loopback target when private access is not allowed", async () => {
    const verdict = await checkOutboundUrl(new URL("http://127.0.0.1:8080/x"), false);
    expect(verdict).toEqual({ ok: false, reason: "internal" });
  });

  it("allows a loopback target when the caller opts in", async () => {
    const verdict = await checkOutboundUrl(new URL("http://127.0.0.1:8080/x"), true);
    expect(verdict).toEqual({ ok: true });
  });

  it("honours the ALLOW_PRIVATE_NETWORK escape hatch", async () => {
    vi.stubEnv("ALLOW_PRIVATE_NETWORK", "1");
    try {
      expect(allowPrivateNetwork()).toBe(true);
      expect(await checkOutboundUrl(new URL("http://10.0.0.1/x"), false)).toEqual({ ok: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not treat a stray ALLOW_PRIVATE_NETWORK value as opt-in", async () => {
    vi.stubEnv("ALLOW_PRIVATE_NETWORK", "no");
    try {
      expect(allowPrivateNetwork()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
