import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { PinnedRequestError, pinnedRequest, type PinnedResponse } from "../../net/pinned-request.js";
import { resolveOutboundTarget } from "../../net/ssrf.js";

/**
 * HTTP(S) fetch tool — the auriga port of agent-world's `http` node.
 *
 * Deliberately narrow, because a fetch tool is the easiest place to turn an
 * agent into an open proxy:
 *
 * - Only `http:` and `https:` are accepted. `file:`, `data:`, `ftp:` and
 *   everything else are refused before any socket is opened.
 * - Redirects are **not** followed unless the caller asks (`followRedirects`).
 *   By default the response reports the status and `location`, handing the
 *   decision back — a silent chain is how an allowlist gets bypassed one hop
 *   at a time. When following is requested, every hop is re-resolved and
 *   re-checked (a redirect to an internal address is refused), cross-origin
 *   hops drop credential headers, and 301/302/303 downgrade the method to GET,
 *   so following is as safe as not following.
 * - The body is capped while reading, not after: a 2 GB response cannot be
 *   buffered by mistake.
 *
 * Host allow/deny lists are likewise G6. This tool does not pretend to have
 * them.
 */

const DEFAULT_MAX_BODY_CHARS = 20_000;
const MAX_MAX_BODY_CHARS = 200_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_TIMEOUT_MS = 60_000;
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
/** Redirect hops to follow before giving up (the original's default). */
const MAX_REDIRECTS = 5;
/**
 * Headers that may carry credentials, stripped when a hop crosses origins.
 * Mirrors the original's pattern: explicit names plus any name with a
 * key/token/secret/credential/password/signature/auth segment.
 */
const SENSITIVE_HEADER =
  /^(authorization|proxy-authorization|cookie|set-cookie|.*(?:api[-_]?key|token|secret|credential|password|signature|auth).*)$/i;

function stripSensitive(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADER.test(key)) out[key] = value;
  }
  return out;
}

interface FetchInput {
  url?: unknown;
  method?: unknown;
  headers?: unknown;
  body?: unknown;
  timeoutMs?: unknown;
  maxBodyChars?: unknown;
  allowPrivate?: unknown;
  followRedirects?: unknown;
}

function fail(error: string): ToolResult {
  return { ok: false, output: "", truncated: false, error };
}

function normalizeHeaders(input: unknown): Record<string, string> | string {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) return "headers must be an object of string values";
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (typeof value !== "string") return `header "${key}" must be a string`;
    out[key] = value;
  }
  return out;
}

export const httpFetchTool: Tool = {
  name: "http_fetch",
  description:
    "Fetch an http(s) URL and return status, headers of interest and a capped text body. Does not follow redirects by default; reports the location instead. Set followRedirects to follow up to 5 hops, each re-checked against the same SSRF guard.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL to fetch." },
      method: { type: "string", description: "HTTP method; defaults to GET." },
      headers: { type: "object", description: "Optional request headers (string values only)." },
      body: { type: "string", description: "Optional request body for non-GET methods." },
      timeoutMs: { type: "number", description: "Request timeout in milliseconds (default 20000, max 60000)." },
      maxBodyChars: { type: "number", description: "Body character cap (default 20000, max 200000)." },
      allowPrivate: {
        type: "boolean",
        description: "Allow a loopback/private target. Defaults to false; refused targets are internal IPs.",
      },
      followRedirects: {
        type: "boolean",
        description: "Follow 3xx redirects (up to 5 hops), re-checking each hop. Defaults to false.",
      },
    },
    required: ["url"],
  },
  dangerLevel: 3,
  outputContract: { requiredFields: ["status", "url", "body"] },
  // Owns per-call timeoutMs (default 20s, max 60s); opt out of executor guard.
  timeoutMs: 0,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as FetchInput;
    if (typeof args.url !== "string" || args.url.trim() === "") {
      return fail("url must be a non-empty string");
    }

    const capabilities = ctx.backend?.capabilities;
    if (capabilities) {
      if (!capabilities.available) {
        return fail(
          `http_fetch is unavailable: ${capabilities.unavailableReason ?? "execution backend is unavailable"}`,
        );
      }
      if (capabilities.network === "denied") {
        return fail("http_fetch is denied: network access is denied by the current execution backend");
      }
    }

    let parsed: URL;
    try {
      parsed = new URL(args.url);
    } catch {
      return fail(`url is not absolute: ${args.url}`);
    }
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return fail(`protocol not allowed: ${parsed.protocol} (only http and https)`);
    }


    const method = typeof args.method === "string" ? args.method.toUpperCase() : "GET";
    if (!ALLOWED_METHODS.has(method)) {
      return fail(`method not allowed: ${method}`);
    }

    const headers = normalizeHeaders(args.headers);
    if (typeof headers === "string") return fail(headers);

    const rawTimeout = typeof args.timeoutMs === "number" ? args.timeoutMs : DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(rawTimeout) || rawTimeout <= 0) return fail("timeoutMs must be a positive number");
    const timeoutMs = Math.min(rawTimeout, MAX_TIMEOUT_MS);

    const rawMax = typeof args.maxBodyChars === "number" ? args.maxBodyChars : DEFAULT_MAX_BODY_CHARS;
    if (!Number.isFinite(rawMax) || rawMax <= 0) return fail("maxBodyChars must be a positive number");
    const maxBodyChars = Math.min(Math.floor(rawMax), MAX_MAX_BODY_CHARS);

    if (args.body !== undefined && typeof args.body !== "string") {
      return fail("body must be a string");
    }

    if (args.allowPrivate !== undefined && typeof args.allowPrivate !== "boolean") {
      return fail("allowPrivate must be a boolean");
    }

    const followRedirects = args.followRedirects === true;
    if (args.followRedirects !== undefined && typeof args.followRedirects !== "boolean") {
      return fail("followRedirects must be a boolean");
    }

    let current = parsed;
    let currentMethod = method;
    let currentHeaders = headers;
    let currentBody =
      args.body !== undefined && method !== "GET" && method !== "HEAD" ? args.body : undefined;

    for (let hop = 0; ; hop++) {
      // One resolution decides both "is this internal?" and "which IP do we
      // connect to". Splitting those into two lookups is the DNS-rebinding
      // window this guard exists to close. Every hop goes through it, so a
      // redirect cannot walk the caller into a private address.
      const target = await resolveOutboundTarget(current, args.allowPrivate === true);
      if (!target.ok) {
        if (target.reason === "protocol") {
          return fail(
            hop === 0
              ? `protocol not allowed: ${current.protocol} (only http and https)`
              : `redirect protocol not allowed: ${current.protocol}`,
          );
        }
        return fail(
          hop === 0
            ? `refusing to fetch an internal or private address: ${current.hostname}`
            : `redirect target is internal or private: ${current.hostname}`,
        );
      }

      let outcome: PinnedResponse;
      try {
        outcome = await pinnedRequest(current, {
          method: currentMethod,
          headers: currentHeaders,
          ...(currentBody !== undefined ? { body: currentBody } : {}),
          signal: ctx.signal,
          timeoutMs,
          maxBodyChars,
          ...(target.pin ? { pin: target.pin } : {}),
          skipBodyWhen: status => status >= 300 && status < 400,
        });
      } catch (e) {
        if (e instanceof PinnedRequestError && e.kind === "timeout") {
          return fail(`request timed out after ${String(timeoutMs)}ms`);
        }
        if (e instanceof PinnedRequestError && e.kind === "aborted") return fail("request aborted");
        return fail((e as Error).message);
      }

      const isRedirect = outcome.status >= 300 && outcome.status < 400;
      const location = outcome.headers["location"];

      // A 3xx without a Location, or one the caller did not ask to follow, is
      // handed back as-is: there is nothing to follow and a wrong guess would
      // invent a second request.
      if (!isRedirect || !followRedirects || typeof location !== "string" || location === "") {
        const payload = {
          status: outcome.status,
          url: parsed.toString(),
          ...(isRedirect ? { redirect: true } : {}),
          ...(isRedirect ? { location: typeof location === "string" ? location : null } : {}),
          ...(hop > 0 ? { finalUrl: current.toString(), redirects: hop } : {}),
          contentType: (() => {
            const ct = outcome.headers["content-type"];
            return typeof ct === "string" ? ct : null;
          })(),
          bytesRead: outcome.bytesRead,
          bodyTruncated: outcome.bodyTruncated,
          body: outcome.body,
        };
        return { ok: true, output: JSON.stringify(payload), truncated: false };
      }

      if (hop + 1 > MAX_REDIRECTS) {
        return fail(`too many redirects (more than ${String(MAX_REDIRECTS)})`);
      }

      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return fail(`redirect location is not a valid URL: ${location}`);
      }
      if (!ALLOWED_PROTOCOLS.has(next.protocol)) {
        return fail(`redirect protocol not allowed: ${next.protocol} (only http and https)`);
      }

      // Cross-origin: credentials minted for the previous host must not travel.
      if (next.origin !== current.origin) currentHeaders = stripSensitive(currentHeaders);

      // 301/302 on a non-GET, or any 303, means "the result lives elsewhere":
      // re-sending the body would repeat a write at the new location.
      if (
        outcome.status === 303 ||
        ((outcome.status === 301 || outcome.status === 302) &&
          currentMethod !== "GET" &&
          currentMethod !== "HEAD")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
      }

      current = next;
    }
  },
};
