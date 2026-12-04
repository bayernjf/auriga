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
  };
}

function num(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) ? x : undefined;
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
  return { promptTokens: p, completionTokens: c, totalTokens: total ?? p + c };
}
