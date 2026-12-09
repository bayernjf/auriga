import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * Minimal outbound HTTP client that can **pin the connection to a validated IP**.
 *
 * This exists for one reason: Node's global `fetch` gives no way to say "connect
 * to this address, but present this hostname". That gap is what makes the usual
 * SSRF guard check-then-connect — the name is resolved once to pass the check and
 * may resolve again when the socket opens (DNS rebinding). Providing a `lookup`
 * that always answers with the address that was already checked closes that
 * window, because the checker and the connector see the same IP.
 *
 * Scope is deliberately small — one request, manual redirects, capped body — so
 * it stays a transport rather than growing into a general HTTP stack.
 */

export interface PinnedAddress {
  address: string;
  family: number;
}

export interface PinnedRequestOptions {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
  maxBodyChars: number;
  /**
   * Address the TCP connection must use. Omitted means the platform resolver
   * decides — correct for IP-literal targets (which cannot be rebound) and for
   * callers that intentionally allow a private target.
   */
  pin?: PinnedAddress;
  /**
   * Skip reading the body for responses this predicate selects. Used for
   * redirects: following is the caller's job, so the body is irrelevant.
   */
  skipBodyWhen?: (status: number) => boolean;
}

export interface PinnedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  bodyTruncated: boolean;
  bytesRead: number;
}

export type PinnedErrorKind = "timeout" | "aborted";

export class PinnedRequestError extends Error {
  constructor(
    public readonly kind: PinnedErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "PinnedRequestError";
  }
}

/**
 * Build the `lookup` option. Node may call it with `all: true` (happy-eyeballs
 * path), so the shape has to match what was asked for; returning the scapegoat
 * shape for the other mode makes the connection fail in a confusing place.
 */
function pinnedLookup(pin: PinnedAddress) {
  return (
    _hostname: string,
    options: { all?: boolean | undefined },
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ): void => {
    if (options?.all) {
      callback(null, [{ address: pin.address, family: pin.family }]);
      return;
    }
    callback(null, pin.address, pin.family);
  };
}

export function pinnedRequest(url: URL, options: PinnedRequestOptions): Promise<PinnedResponse> {
  return new Promise<PinnedResponse>((resolve, reject) => {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      reject(new Error(`unsupported protocol: ${url.protocol}`));
      return;
    }

    const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      fn();
    };

    const req = transport(
      url,
      {
        method: options.method,
        headers: options.headers,
        // One connection per request. A pooled keep-alive socket is keyed by
        // host:port, so a second call with a different pin would silently reuse
        // the first connection and never consult the lookup at all.
        agent: false,
        ...(options.pin ? { lookup: pinnedLookup(options.pin) } : {}),
        // SNI and the Host header keep the original name; only the socket
        // address is pinned.
        ...(url.protocol === "https:" ? { servername: url.hostname } : {}),
      },
      res => {
        if (options.skipBodyWhen?.(res.statusCode ?? 0)) {
          res.destroy();
          finish(() => {
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: "",
              bodyTruncated: false,
              bytesRead: 0,
            });
          });
          return;
        }

        let body = "";
        let bytesRead = 0;
        let bodyTruncated = false;

        res.on("data", (chunk: Buffer) => {
          if (bodyTruncated) return;
          bytesRead += chunk.byteLength;
          body += chunk.toString("utf8");
          if (body.length > options.maxBodyChars) {
            body = body.slice(0, options.maxBodyChars);
            bodyTruncated = true;
            // Stop pulling bytes: a 2 GB response must not be buffered "just in
            // case" before the cap is applied.
            res.destroy();
          }
        });

        const complete = (): void => {
          finish(() => {
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body, bodyTruncated, bytesRead });
          });
        };
        res.on("end", complete);
        // `destroy()` after the cap skips `end`; resolve from `close` too, so a
        // truncated response still returns its partial body.
        res.on("close", complete);
        res.on("error", (err: Error) => {
          finish(() => {
            reject(err);
          });
        });
      },
    );

    req.on("error", (err: Error) => {
      finish(() => {
        reject(err);
      });
    });

    // An explicit timer rather than req.setTimeout: the socket-level timer
    // does not cover the connect phase on every platform, so a target that
    // accepts the SYN and then stalls, or one that never answers, could exceed
    // the budget by the kernel's SYN timeout instead.
    timer = setTimeout(() => {
      const err = new PinnedRequestError("timeout", `request timed out after ${String(options.timeoutMs)}ms`);
      req.destroy(err);
      finish(() => {
        reject(err);
      });
    }, options.timeoutMs);

    if (options.signal) {
      const onAbort = (): void => {
        const err = new PinnedRequestError("aborted", "request aborted by caller");
        req.destroy(err);
        finish(() => {
          reject(err);
        });
      };
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}
