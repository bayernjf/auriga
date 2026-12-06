import type { TokenUsage } from "../types.js";

/** Zeroed usage; the identity for `addUsage`. */
export function emptyUsage(): TokenUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    // Absent on both sides stays absent: a fabricated zero would read as
    // "the provider reported no cache hit" instead of "it did not report".
    ...(a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined
      ? { cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0) }
      : {}),
    ...(a.reasoningTokens !== undefined || b.reasoningTokens !== undefined
      ? { reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0) }
      : {}),
  };
}

function num(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) ? x : undefined;
}

function asRecord(x: unknown): Record<string, unknown> | undefined {
  return typeof x === "object" && x !== null ? (x as Record<string, unknown>) : undefined;
}

/**
 * Read an OpenAI-compatible `usage` object. Providers differ (snake_case on
 * the wire, camelCase from some gateways), and a missing or partial object
 * yields `undefined` rather than zeros, so "unknown" never looks like "free".
 */
export function parseUsage(raw: unknown): TokenUsage | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const prompt = num(r.prompt_tokens) ?? num(r.promptTokens) ?? num(r.input_tokens);
  const completion = num(r.completion_tokens) ?? num(r.completionTokens) ?? num(r.output_tokens);
  const total = num(r.total_tokens) ?? num(r.totalTokens);
  if (prompt === undefined && completion === undefined && total === undefined) return undefined;
  const p = prompt ?? 0;
  const c = completion ?? 0;
  const promptDetails = asRecord(r.prompt_tokens_details ?? r.promptTokensDetails);
  const completionDetails = asRecord(r.completion_tokens_details ?? r.completionTokensDetails);
  const cached =
    num(r.cache_read_input_tokens) ??
    num(r.cached_tokens) ??
    num(promptDetails?.cached_tokens) ??
    num(promptDetails?.cachedTokens);
  const reasoning =
    num(r.reasoning_tokens) ??
    num(r.reasoningTokens) ??
    num(completionDetails?.reasoning_tokens) ??
    num(completionDetails?.reasoningTokens);
  return {
    promptTokens: p,
    completionTokens: c,
    totalTokens: total ?? p + c,
    ...(cached !== undefined ? { cacheReadTokens: cached } : {}),
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
  };
}
