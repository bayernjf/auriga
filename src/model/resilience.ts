/**
 * Unified model request failure classification (AU-90).
 *
 * The policy is deliberately one place: HTTP statuses, transport failures,
 * timeouts and stream interruptions all map to a small set of kinds. Retry and
 * fallback both branch on these helpers instead of re-parsing messages.
 */

export type ModelFailureKind =
  | "rate_limit"
  | "quota_exhausted"
  | "server"
  | "request_timeout_http"
  | "timeout"
  | "connection"
  | "stream_interrupted"
  | "deterministic"
  | "aborted"
  | "unknown";

export interface ModelFailureInfo {
  kind: ModelFailureKind;
  status?: number;
  retryAfterMs?: number;
  retryable: boolean;
  fallbackEligible: boolean;
}

/** An upstream reply the provider refused; the status is part of the failure. */
export class ModelRequestError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, detail: string, options: { retryAfterMs?: number } = {}) {
    super(`model request failed: ${status} ${detail}`);
    this.name = "ModelRequestError";
    this.status = status;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

/** Request deadline expired (not a caller abort). */
export class ModelTimeoutError extends Error {
  readonly timeoutMs: number;
  readonly phase: "request" | "first_response" | "stream_idle";

  constructor(timeoutMs: number, cause?: unknown, phase: "request" | "first_response" | "stream_idle" = "request") {
    const label =
      phase === "first_response"
        ? "model first response timed out"
        : phase === "stream_idle"
          ? "model stream idle timed out"
          : "model request timed out";
    super(`${label} after ${timeoutMs}ms`, cause === undefined ? undefined : { cause });
    this.name = "ModelTimeoutError";
    this.timeoutMs = timeoutMs;
    this.phase = phase;
  }
}

/**
 * A streaming response ended or broke before its completion marker. A partial
 * output is never returned as a successful Message.
 */
export class StreamInterruptedError extends Error {
  readonly partialOutput: boolean;

  constructor(detail: string, partialOutput: boolean, cause?: unknown) {
    super(
      `${partialOutput ? "model stream interrupted after partial output" : "model stream interrupted"}: ${detail}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "StreamInterruptedError";
    this.partialOutput = partialOutput;
  }
}

/** One model's failure while walking a fallback chain. */
export interface ModelAttemptFailure {
  model: string;
  error: unknown;
}

/**
 * The whole fallback chain failed. `failures` keeps every original error and
 * the message prints each one, so a fallback never hides why the primary
 * failed.
 */
export class ModelFallbackError extends Error {
  readonly failures: ModelAttemptFailure[];

  constructor(failures: ModelAttemptFailure[]) {
    const detail = failures
      .map(({ model, error }) => `${model}: ${error instanceof Error ? error.message : String(error)}`)
      .join("; ");
    super(`all models failed (${detail})`, { cause: failures[0]?.error });
    this.name = "ModelFallbackError";
    this.failures = failures;
  }
}

/** A human-readable reason for fallback audit rows. */
export function failureReason(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Upper bound on a server-supplied `Retry-After` cooldown (10 minutes).
 * Free-tier / shared-quota endpoints can use multi-minute windows: Agnes's
 * 5-minute quota window replies `Retry-After: ~298`. Clamping that to 60s fired
 * retries while the slot was still cooling down, burning all six 429 attempts
 * across five 60s sleeps (~300s of model_call time) and failing the call before
 * reaching a fresh window. Honoring the header up to 10 minutes lands the very
 * next retry in an allowed window; `sleepMs` still aborts immediately on the
 * caller signal (user cancel / eval case timeout).
 */
export const MAX_RETRY_AFTER_MS = 600_000;

function retryAfterFromHeaders(headers: Headers | undefined): number | undefined {
  const raw = headers?.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(raw);
  if (Number.isFinite(date)) {
    const delta = date - Date.now();
    if (delta > 0) return Math.min(delta, MAX_RETRY_AFTER_MS);
  }
  return undefined;
}

export function retryAfterMsFromResponse(res: Response): number | undefined {
  return retryAfterFromHeaders(res.headers);
}

const TRANSIENT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_DESTROYED",
]);

const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function classifyStatus(status: number): ModelFailureKind {
  if (status === 429) return "rate_limit";
  if (status === 408) return "request_timeout_http";
  if (status >= 500 && status <= 599) return "server";
  return "deterministic";
}

/**
 * 429 envelopes that mean the day's quota is gone rather than a short burst
 * window. Agnes China free tier says "今日文本额度已用完…每 5 分钟可请求 1 次"
 * with Retry-After ~298s; sleeping through every turn would turn a clear
 * quota error into a multi-minute hang or an eval timeout. Keep transient 429
 * (including 5-minute cooldowns) retryable, but fail this class fast and let
 * fallback chains try another model. Other providers use insufficient_quota /
 * daily quota wording.
 */
export function isDailyQuotaExhaustedMessage(message: string): boolean {
  return /今日[^。\n]{0,20}额度[^。\n]{0,20}(?:用完|耗尽)|每日[^。\n]{0,20}额度[^。\n]{0,20}(?:用完|耗尽)|daily\s+(?:text\s+)?quota[^.\n]{0,40}(?:exhaust|used|reached)|insufficient_quota|quota[^.\n]{0,40}(?:exhausted|exceeded)/i.test(
    message,
  );
}

type ErrorLike = {
  name?: unknown;
  message?: unknown;
  code?: unknown;
  status?: unknown;
  retryAfterMs?: unknown;
  partialOutput?: unknown;
  cause?: unknown;
};

/** Classify an error (including its cause chain) into the request policy. */
export function classifyModelFailure(error: unknown): ModelFailureInfo {
  let current: unknown = error;
  let streamPartial: boolean | undefined;
  let streamInterrupted = false;
  let sawConnection = false;
  let sawTimeout = false;
  let firstStatus: number | undefined;
  let retryAfterMs: number | undefined;
  let quotaExhausted = false;

  for (let depth = 0; depth < 8 && current !== null && current !== undefined; depth++) {
    const item = current as ErrorLike;
    if (current instanceof ModelTimeoutError) {
      sawTimeout = true;
    }
    if (current instanceof StreamInterruptedError) {
      streamInterrupted = true;
      streamPartial = current.partialOutput;
    }
    if (current instanceof ModelRequestError) {
      if (current.status !== 200) firstStatus ??= current.status;
      if (current.status === 429 && isDailyQuotaExhaustedMessage(current.message)) quotaExhausted = true;
      retryAfterMs ??= current.retryAfterMs;
    } else if (typeof item.status === "number" && item.status > 0) {
      firstStatus ??= item.status;
    }
    if (typeof item.retryAfterMs === "number" && item.retryAfterMs > 0) retryAfterMs ??= item.retryAfterMs;
    if (item.name === "TimeoutError" || /timed out after/i.test(String(item.message ?? ""))) sawTimeout = true;
    if (item.name === "AbortError" && !sawTimeout) {
      // Caller abort is never retried or failed over.
      if (depth === 0) {
        return { kind: "aborted", retryable: false, fallbackEligible: false };
      }
    }
    const code = typeof item.code === "string" ? item.code : undefined;
    if (code && TIMEOUT_CODES.has(code)) sawTimeout = true;
    if (code && TRANSIENT_CODES.has(code)) sawConnection = true;
    if (item.name === "TypeError" && /fetch failed|terminated/i.test(String(item.message ?? ""))) {
      sawConnection = true;
    }
    if (/socket hang up|other side closed|connection reset|network error/i.test(String(item.message ?? ""))) {
      sawConnection = true;
    }
    current = item.cause;
  }

  let kind: ModelFailureKind;
  if (streamInterrupted) kind = "stream_interrupted";
  else if (quotaExhausted) kind = "quota_exhausted";
  else if (firstStatus !== undefined) kind = classifyStatus(firstStatus);
  else if (sawTimeout) kind = "timeout";
  else if (sawConnection) kind = "connection";
  else if (error instanceof Error && error.name === "AbortError") kind = "aborted";
  else kind = "unknown";

  const retryable =
    kind === "rate_limit" ||
    kind === "server" ||
    kind === "request_timeout_http" ||
    kind === "timeout" ||
    kind === "connection" ||
    (kind === "stream_interrupted" && streamPartial === false);
  const fallbackEligible =
    kind === "rate_limit" ||
    kind === "quota_exhausted" ||
    kind === "server" ||
    kind === "request_timeout_http" ||
    kind === "timeout" ||
    kind === "connection" ||
    (kind === "stream_interrupted" && streamPartial === false);

  return {
    kind,
    ...(firstStatus !== undefined ? { status: firstStatus } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    retryable,
    fallbackEligible,
  };
}

export function isRetryableFailure(error: unknown): boolean {
  return classifyModelFailure(error).retryable;
}

export function isFallbackEligible(error: unknown): boolean {
  return classifyModelFailure(error).fallbackEligible;
}

/** 429 keeps its pre-AU-90 behavior; 5xx backs off 500ms/1s (AU-156); other transient classes retry sooner. */
export function retryDelayMs(error: unknown, attempt: number): number {
  const info = classifyModelFailure(error);
  if (info.retryAfterMs !== undefined) return info.retryAfterMs;
  if (info.kind === "rate_limit") return Math.min(2_000 * 2 ** attempt, 30_000);
  if (info.kind === "server") return Math.min(500 * 2 ** attempt, 5_000);
  return Math.min(250 * 2 ** attempt, 5_000);
}

/**
 * Total attempts (first try included). Daily-quota 429s fail on the first try
 * (fallback chains may still switch models); transient 429 gets six attempts.
 * Without Retry-After the backoff is 2s+4s+8s+16s+30s = 60s, enough to cross
 * the observed free-tier one-minute window. 5xx keeps three attempts but
 * widens sleeps from 250ms/500ms (0.75s total) to 500ms/1s (1.5s total) to ride
 * out brief upstream gateway 500 waves without delaying fallback/failure
 * reporting beyond ~1.5s. Other transient failures keep three attempts and
 * 250ms/500ms.
 */
export function maxAttemptsFor(error: unknown): number {
  const kind = classifyModelFailure(error).kind;
  if (kind === "quota_exhausted") return 1;
  return kind === "rate_limit" ? 6 : 3;
}
