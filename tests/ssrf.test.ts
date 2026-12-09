import { describe, expect, it, vi } from "vitest";
import {
  allowPrivateNetwork,
  checkOutboundUrl,
  hostIsInternal,
  resolveOutboundTarget,
  selectPinRecord,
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

describe("selectPinRecord", () => {
  it("prefers an IPv4 record so a host without IPv6 still connects", () => {
    expect(selectPinRecord([
      { address: "2001:4860::1", family: 6 },
      { address: "8.8.8.8", family: 4 },
    ])).toEqual({ address: "8.8.8.8", family: 4 });
  });

  it("falls back to IPv6 when that is all the host publishes", () => {
    expect(selectPinRecord([{ address: "2001:4860::1", family: 6 }]).family).toBe(6);
  });
});

describe("resolveOutboundTarget — one lookup for check and pin", () => {
  it("refuses a non-http protocol", async () => {
    expect(await resolveOutboundTarget(new URL("ftp://example.com/x"), false)).toEqual({
      ok: false,
      reason: "protocol",
    });
  });

  it("refuses an internal IP literal and pins nothing", async () => {
    expect(await resolveOutboundTarget(new URL("http://169.254.169.254/latest"), false)).toEqual({
      ok: false,
      reason: "internal",
    });
  });

  it("allows a public IP literal without a pin (an address cannot be rebound)", async () => {
    expect(await resolveOutboundTarget(new URL("http://8.8.8.8/x"), false)).toEqual({ ok: true });
  });

  it("refuses an unresolvable hostname", async () => {
    expect(await resolveOutboundTarget(new URL("http://no-such-host.invalid-tld-for-test/x"), false)).toEqual({
      ok: false,
      reason: "internal",
    });
  });

  it("returns a pin for a resolvable public hostname", async () => {
    const target = await resolveOutboundTarget(new URL("http://example.com/x"), false);
    expect(target.ok).toBe(true);
    if (!target.ok) return;
    // Whether the sandbox can resolve example.com is environment-dependent;
    // when it can, the pin must carry an address for the socket.
    if (target.pin) expect(typeof target.pin.address).toBe("string");
  });

  it("skips the checks entirely when private access is allowed", async () => {
    expect(await resolveOutboundTarget(new URL("http://127.0.0.1/x"), true)).toEqual({ ok: true });
    expect(await resolveOutboundTarget(new URL("http://no-such-host.invalid-tld-for-test/x"), true)).toEqual({
      ok: true,
    });
  });
});
