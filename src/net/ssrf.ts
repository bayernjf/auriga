import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * SSRF guard for outbound requests — ported from agent-world's `ssrf.ts`.
 *
 * The core idea is to decide on the *resolved* IP, not the hostname string:
 * a name that resolves into 127.0.0.1, 10.0.0.0/8, 169.254.0.0/16 (cloud
 * metadata) or ::1 is refused however it was spelled.
 *
 * What this does NOT do, stated because the difference matters:
 *
 * - It cannot close the DNS-rebinding window. A check-then-fetch sequence
 *   resolves once to pass the check and may resolve again to connect; pinning
 *   the connection to the validated IP needs a custom dispatcher (undici), and
 *   auriga has no such dependency. Closing that window belongs to the sandbox
 *   work, not here.
 * - It is not a network sandbox. A tool that already holds a socket is not
 *   affected.
 *
 * So: this raises the cost of a naive internal-target request. It is not a
 * boundary you can point at and call "isolated".
 */

/** Env opt-out for deployments that intentionally reach LAN services. */
export function allowPrivateNetwork(): boolean {
  const v = process.env["ALLOW_PRIVATE_NETWORK"];
  if (v === undefined) return false;
  return v === "1" || v.toLowerCase() === "true";
}

function ipv4UintIsInternal(v: number): boolean {
  const a = (v >>> 24) & 0xff;
  const b = (v >>> 16) & 0xff;
  return (
    a === 0 || // 0.0.0.0/8
    a === 10 || // 10.0.0.0/8
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGN 100.64.0.0/10
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 0) || // 192.0.0.0/24
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 198 && (b === 18 || b === 19)) || // benchmark 198.18.0.0/15
    a >= 224 // multicast 224/4 + reserved 240/4 + broadcast
  );
}

/** IPv4 literal check. Unparseable input is treated as internal (fail-closed). */
export function ipv4IsInternal(ip: string): boolean {
  const o = ip.split(".").map(Number);
  if (o.length !== 4 || o.some(n => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c, d] = o as [number, number, number, number];
  return ipv4UintIsInternal(((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
}

/** Normalize an IPv6 address (dotted-quad tail included) into eight segments. */
export function ipv6Segments(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const v4tail = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.slice(s.lastIndexOf(":") + 1));
  if (v4tail) {
    const o = v4tail.slice(1).map(Number);
    if (o.some(n => Number.isNaN(n) || n > 255)) return null;
    const [p, q, r, t] = o as [number, number, number, number];
    s = `${s.slice(0, s.lastIndexOf(":") + 1)}${((p << 8) | q).toString(16)}:${((r << 8) | t).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (part === "") return [];
    const segs: number[] = [];
    for (const h of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
      segs.push(parseInt(h, 16));
    }
    return segs;
  };
  const head = parsePart(halves.length === 2 ? (halves[0] as string) : s);
  const tail = halves.length === 2 ? parsePart(halves[1] as string) : [];
  if (!head || !tail) return null;
  const segs = [...head, ...tail];
  if (halves.length === 2) {
    if (segs.length > 8) return null;
    while (segs.length < 8) segs.splice(head.length, 0, 0);
  }
  return segs.length === 8 ? segs : null;
}

/** IPv6 literal check. Unparseable input is treated as internal (fail-closed). */
export function ipv6IsInternal(ip: string): boolean {
  const s = ip.toLowerCase().split("%")[0] as string;
  const seg = ipv6Segments(s);
  if (!seg) return true;
  const [s0, s1, s5, s6, s7] = [seg[0], seg[1], seg[5], seg[6], seg[7]] as [
    number, number, number, number, number,
  ];
  // :: and ::1
  if (seg.every(x => x === 0)) return true;
  if (seg.slice(0, 7).every(x => x === 0) && s7 === 1) return true;
  // IPv4-mapped ::ffff:0:0/96 — both ::ffff:7f00:1 and ::ffff:127.0.0.1 land here.
  if (seg.slice(0, 5).every(x => x === 0) && s5 === 0xffff) {
    return ipv4UintIsInternal(((s6 << 16) | s7) >>> 0);
  }
  // IPv4-compatible ::a.b.c.d and the bare ::x:y form.
  if (seg.slice(0, 6).every(x => x === 0)) return true;
  // NAT64 64:ff9b::/96 — the embedded IPv4 address decides.
  if (s0 === 0x64 && s1 === 0xff9b && seg.slice(2, 6).every(x => x === 0)) {
    return ipv4UintIsInternal(((s6 << 16) | s7) >>> 0);
  }
  if (s0 === 0x2001 && s1 === 0x0000) return true; // Teredo
  if (s0 === 0x2001 && s1 === 0x0db8) return true; // documentation
  if ((s0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((s0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((s0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

const DNS_MAX_ATTEMPTS = 3;
const DNS_RETRY_BASE_MS = 120;

function dnsSettle(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Resolve A/AAAA records with bounded retries for *transient* resolver
 * failures. A successful answer — public or internal — is returned immediately;
 * only a failed lookup is retried, so an internal answer is never retried into
 * acceptance.
 */
export async function resolveDnsRecords(hostname: string): Promise<Array<{ address: string; family: number }>> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < DNS_MAX_ATTEMPTS; attempt++) {
    try {
      const records = await dnsLookup(hostname, { all: true });
      if (records.length > 0) return records;
      lastErr = new Error(`empty DNS answer for ${hostname}`);
    } catch (err) {
      lastErr = err;
    }
    if (attempt < DNS_MAX_ATTEMPTS - 1) await dnsSettle(DNS_RETRY_BASE_MS * 2 ** attempt);
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Hostnames that name an internal target without resolving. */
const DENIED_HOSTNAME = /^(localhost|.*\.localhost|.*\.local|metadata\.google\.internal)$/i;

/**
 * Refuse a hostname that encodes an internal IP literal rather than resolving
 * to one: decimal (2130706433), hex (0x7f000001), and the nip.io / sslip.io
 * wildcard-DNS services that turn an IP into a name.
 */
export function literalHostIsInternal(host: string): boolean {
  const family = isIP(host);
  if (family === 4) return ipv4IsInternal(host);
  if (family === 6) return ipv6IsInternal(host);
  if (/^\d+$/.test(host)) {
    const n = Number(host);
    if (Number.isFinite(n) && n >= 0 && n <= 0xffffffff) return ipv4UintIsInternal(n >>> 0);
  }
  if (/^0x[0-9a-f]+$/i.test(host)) {
    const n = Number.parseInt(host, 16);
    if (Number.isFinite(n) && n >= 0 && n <= 0xffffffff) return ipv4UintIsInternal(n >>> 0);
  }
  if (/\.(nip\.io|sslip\.io)$/i.test(host)) return true;
  return DENIED_HOSTNAME.test(host);
}

/**
 * True when the host is internal. An unresolvable host counts as internal:
 * "we could not tell" must not read as "safe".
 */
export async function hostIsInternal(hostname: string): Promise<boolean> {
  if (literalHostIsInternal(hostname)) return true;
  const family = isIP(hostname);
  if (family) return family === 4 ? ipv4IsInternal(hostname) : ipv6IsInternal(hostname);
  try {
    const records = await resolveDnsRecords(hostname);
    // Refuse when ANY record is internal: a mixed answer is the classic
    // half-open rebinding setup.
    return records.some(r => (r.family === 4 ? ipv4IsInternal(r.address) : ipv6IsInternal(r.address)));
  } catch {
    return true;
  }
}

export type SsrfVerdict = { ok: true } | { ok: false; reason: "protocol" | "internal" };

/**
 * Validate a URL before any socket is opened. `allowPrivate` is the per-call
 * opt-out; the env opt-out is checked by the caller so a single call cannot
 * silently widen a process-wide setting.
 */
export async function checkOutboundUrl(url: URL, allowPrivate: boolean): Promise<SsrfVerdict> {
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "protocol" };
  if (allowPrivate || allowPrivateNetwork()) return { ok: true };
  return (await hostIsInternal(url.hostname)) ? { ok: false, reason: "internal" } : { ok: true };
}

/**
 * Pick the single address the connection must use, preferring IPv4. A pinned
 * connection never falls back to another record, so pinning a AAAA entry on a
 * host without IPv6 would fail every request even though IPv4 works.
 */
export function selectPinRecord(records: Array<{ address: string; family: number }>): {
  address: string;
  family: number;
} {
  const chosen = records.find(r => r.family === 4) ?? records[0];
  if (!chosen) throw new Error("cannot pin an empty DNS answer");
  return { address: chosen.address, family: chosen.family };
}

/**
 * Resolve a target once and return the address to pin the socket to.
 *
 * This is the same resolution used for the internal-address decision, which is
 * the whole point: a separate "check" lookup and "connect" lookup is exactly the
 * window DNS rebinding exploits.
 *
 * - IP literal: validated in place, returned as its own pin (nothing to rebind).
 * - Hostname, private access not allowed: refused if ANY record is internal.
 * - Hostname, private access allowed: pin when resolvable, otherwise leave it
 *   to the platform resolver.
 * - Unresolvable, private access not allowed: refused ("could not tell" is not
 *   "safe").
 */
export type OutboundTarget =
  | { ok: true; pin?: { address: string; family: number } }
  | { ok: false; reason: "protocol" | "internal" };

export async function resolveOutboundTarget(
  url: URL,
  allowPrivate: boolean,
): Promise<OutboundTarget> {
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "protocol" };
  if (allowPrivate || allowPrivateNetwork()) return { ok: true };

  const hostname = url.hostname;
  const family = isIP(hostname);
  if (family) {
    const internal = family === 4 ? ipv4IsInternal(hostname) : ipv6IsInternal(hostname);
    // An IP literal cannot be rebound, so no pin is needed — but it still has
    // to be public.
    return internal ? { ok: false, reason: "internal" } : { ok: true };
  }
  if (literalHostIsInternal(hostname)) return { ok: false, reason: "internal" };

  let records: Array<{ address: string; family: number }>;
  try {
    records = await resolveDnsRecords(hostname);
  } catch {
    return { ok: false, reason: "internal" };
  }
  // A mixed answer is the classic half-open rebinding setup: refuse the whole
  // target rather than filtering the bad records out.
  for (const r of records) {
    if (r.family === 4 ? ipv4IsInternal(r.address) : ipv6IsInternal(r.address)) {
      return { ok: false, reason: "internal" };
    }
  }
  return { ok: true, pin: selectPinRecord(records) };
}
