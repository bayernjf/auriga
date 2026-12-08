import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { checkOutboundUrl } from "../../net/ssrf.js";

/**
 * HTTP(S) fetch tool — the auriga port of agent-world's `http` node.
 *
 * Deliberately narrow, because a fetch tool is the easiest place to turn an
 * agent into an open proxy:
 *
 * - Only `http:` and `https:` are accepted. `file:`, `data:`, `ftp:` and
 *   everything else are refused before any socket is opened.
 * - Redirects are **not** followed automatically. The response reports the
 *   status and `location` instead. Following a redirect chain silently is how
 *   a host allowlist gets bypassed one hop at a time; per-hop re-checking
 *   belongs to the SSRF work in G6, so until that lands the safe behavior is
 *   to hand the decision back to the caller.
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

interface FetchInput {
  url?: unknown;
  method?: unknown;
  headers?: unknown;
  body?: unknown;
  timeoutMs?: unknown;
  maxBodyChars?: unknown;
  allowPrivate?: unknown;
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

/** Read the body up to `maxChars`, cancelling the stream once the cap is hit. */
async function readCapped(
  response: Response,
  maxChars: number,
  signal: AbortSignal | undefined,
): Promise<{ text: string; bodyTruncated: boolean; bytesRead: number }> {
  if (!response.body) return { text: "", bodyTruncated: false, bytesRead: 0 };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytesRead = 0;
  let bodyTruncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (text.length > maxChars) {
        text = text.slice(0, maxChars);
        bodyTruncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    text += decoder.decode();
  } finally {
    if (signal?.aborted) await reader.cancel().catch(() => undefined);
  }
  return { text, bodyTruncated, bytesRead };
}

export const httpFetchTool: Tool = {
  name: "http_fetch",
  description:
    "Fetch an http(s) URL and return status, headers of interest and a capped text body. Does not follow redirects; reports the location instead.",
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
    },
    required: ["url"],
  },
  dangerLevel: 3,
  outputContract: { requiredFields: ["status", "url", "body"] },
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const args = (input ?? {}) as FetchInput;
    if (typeof args.url !== "string" || args.url.trim() === "") {
      return fail("url must be a non-empty string");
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

    // Internal targets are refused by default: a fetch tool that reaches
    // loopback or cloud metadata without being asked to is an SSRF primitive.
    // Checked after cheap local validation so an obvious argument error does
    // not cost a DNS round trip. This is the cheap half of the guard; the
    // rebinding window is still open (see net/ssrf.ts) until the sandbox lands.
    const verdict = await checkOutboundUrl(parsed, args.allowPrivate === true);
    if (!verdict.ok) {
      return fail(`refusing to fetch an internal or private address: ${parsed.hostname}`);
    }

    // Combine the caller's cancellation with the timeout so neither is lost.
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signals: AbortSignal[] = [timeoutSignal];
    if (ctx.signal) signals.push(ctx.signal);
    const signal = AbortSignal.any(signals);

    let response: Response;
    try {
      response = await fetch(parsed, {
        method,
        headers,
        ...(args.body !== undefined && method !== "GET" && method !== "HEAD" ? { body: args.body } : {}),
        redirect: "manual",
        signal,
      });
    } catch (e) {
      const message = (e as Error).message;
      return fail(signal.aborted && timeoutSignal.aborted ? `request timed out after ${String(timeoutMs)}ms` : message);
    }

    const isRedirect = response.status >= 300 && response.status < 400;
    let text = "";
    let bodyTruncated = false;
    let bytesRead = 0;
    if (!isRedirect) {
      try {
        const read = await readCapped(response, maxBodyChars, signal);
        text = read.text;
        bodyTruncated = read.bodyTruncated;
        bytesRead = read.bytesRead;
      } catch (e) {
        return fail(`failed reading response body: ${(e as Error).message}`);
      }
    }

    const payload = {
      status: response.status,
      url: parsed.toString(),
      ...(isRedirect ? { redirect: true } : {}),
      ...(isRedirect ? { location: response.headers.get("location") ?? null } : {}),
      contentType: response.headers.get("content-type"),
      bytesRead,
      bodyTruncated,
      body: text,
    };
    return { ok: true, output: JSON.stringify(payload), truncated: false };
  },
};
