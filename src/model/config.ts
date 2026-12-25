import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Model resolution for non-interactive runs under a restricted environment.
 *
 * A supervising process (agent-ops) spawns auriga with a whitelisted env that
 * deliberately excludes model credentials, so env-only resolution silently
 * falls through to the scripted mock and produces a fake success. A config
 * file resolved from the user's home directory gives the runtime its own
 * credential source that survives the whitelist, without leaking secrets into
 * the child process environment.
 */

export interface ModelHubSource {
  kind: "hub";
  hubUrl: string;
  hubToken: string;
  model?: string;
  /** Per-request deadline in ms; absent means the adapter default. */
  requestTimeoutMs?: number;
  /** Optional deadline in ms until the first response activity arrives. */
  firstResponseTimeoutMs?: number;
  /** Optional max silence in ms between streaming response chunks. */
  streamIdleTimeoutMs?: number;
  /** Ordered fallback aliases/models tried after transient failures (AU-90). */
  fallbackModels?: string[];
  /** Context window of the model; lets a host report `usage_update`. */
  contextWindowTokens?: number;
}

export interface ModelDirectSource {
  kind: "openai";
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Per-request deadline in ms; absent means the adapter default. */
  requestTimeoutMs?: number;
  /** Optional deadline in ms until the first response activity arrives. */
  firstResponseTimeoutMs?: number;
  /** Optional max silence in ms between streaming response chunks. */
  streamIdleTimeoutMs?: number;
  /** Ordered fallback model codes on the same endpoint/key (AU-90). */
  fallbackModels?: string[];
  /** Context window of the model; lets a host report `usage_update`. */
  contextWindowTokens?: number;
}

export type ModelSource = ModelHubSource | ModelDirectSource;
export type ModelResolution = ModelSource | { kind: "mock" };

const HUB_KEYS = new Set([
  "hubUrl",
  "hubToken",
  "model",
  "requestTimeoutMs",
  "firstResponseTimeoutMs",
  "streamIdleTimeoutMs",
  "fallbackModels",
  "contextWindowTokens",
]);
const DIRECT_KEYS = new Set([
  "baseUrl",
  "apiKey",
  "model",
  "requestTimeoutMs",
  "firstResponseTimeoutMs",
  "streamIdleTimeoutMs",
  "fallbackModels",
  "contextWindowTokens",
]);

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function unknownKeys(data: Record<string, unknown>, allowed: Set<string>): string[] {
  return Object.keys(data).filter((k) => !allowed.has(k));
}

/** Default config location: `~/.auriga/model.json` (cwd-independent). */
export function defaultModelConfigPath(home: string = homedir()): string {
  return join(home, ".auriga", "model.json");
}

/** Optional `requestTimeoutMs`: absent, or a positive integer number of ms. */
function readRequestTimeoutMs(data: Record<string, unknown>, where: string): number | undefined {
  const value = data.requestTimeoutMs;
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${where}.requestTimeoutMs: expected a positive integer`);
  }
  return value;
}

/** Optional `firstResponseTimeoutMs`: absent, or a positive integer number of ms. */
function readFirstResponseTimeoutMs(data: Record<string, unknown>, where: string): number | undefined {
  const value = data.firstResponseTimeoutMs;
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${where}.firstResponseTimeoutMs: expected a positive integer`);
  }
  return value;
}

/** Optional `streamIdleTimeoutMs`: absent, or a positive integer number of ms. */
function readStreamIdleTimeoutMs(data: Record<string, unknown>, where: string): number | undefined {
  const value = data.streamIdleTimeoutMs;
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${where}.streamIdleTimeoutMs: expected a positive integer`);
  }
  return value;
}

/** Optional `fallbackModels`: ordered list of non-empty model names/aliases. */
function readFallbackModels(data: Record<string, unknown>, where: string): string[] | undefined {
  const value = data.fallbackModels;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new Error(`${where}.fallbackModels: expected an array of non-empty strings`);
  }
  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of value as string[]) {
    const model = item.trim();
    if (seen.has(model)) continue;
    seen.add(model);
    models.push(model);
  }
  return models;
}

/** Optional `contextWindowTokens`: absent, or a positive integer number of tokens. */
function readContextWindowTokens(data: Record<string, unknown>, where: string): number | undefined {
  const value = data.contextWindowTokens;
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${where}.contextWindowTokens: expected a positive integer`);
  }
  return value;
}

/**
 * Parse a model config document. Two accepted shapes:
 *   { "hubUrl": ..., "hubToken": ..., "model"?: ..., "requestTimeoutMs"?: ..., "firstResponseTimeoutMs"?: ... }
 *   { "baseUrl": ..., "apiKey": ..., "model": ..., "requestTimeoutMs"?: ..., "firstResponseTimeoutMs"?: ... }
 */
export function parseModelConfig(text: string, where = "model config"): ModelSource {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where}: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isRecord(data)) throw new Error(`${where}: expected an object`);

  if (typeof data.hubUrl === "string" && data.hubUrl.length > 0) {
    const extra = unknownKeys(data, HUB_KEYS);
    if (extra.length > 0) throw new Error(`${where}: unknown keys for hub config: ${extra.join(", ")}`);
    if (typeof data.hubToken !== "string" || data.hubToken.length === 0) {
      throw new Error(`${where}.hubToken: expected a non-empty string`);
    }
    if (data.model !== undefined && typeof data.model !== "string") {
      throw new Error(`${where}.model: expected a string`);
    }
    const source: ModelHubSource = { kind: "hub", hubUrl: data.hubUrl, hubToken: data.hubToken };
    if (typeof data.model === "string" && data.model.length > 0) source.model = data.model;
    const timeout = readRequestTimeoutMs(data, where);
    if (timeout !== undefined) source.requestTimeoutMs = timeout;
    const firstTimeout = readFirstResponseTimeoutMs(data, where);
    if (firstTimeout !== undefined) source.firstResponseTimeoutMs = firstTimeout;
    const idleTimeout = readStreamIdleTimeoutMs(data, where);
    if (idleTimeout !== undefined) source.streamIdleTimeoutMs = idleTimeout;
    const fallbacks = readFallbackModels(data, where);
    if (fallbacks !== undefined) source.fallbackModels = fallbacks;
    const window = readContextWindowTokens(data, where);
    if (window !== undefined) source.contextWindowTokens = window;
    return source;
  }

  if (typeof data.baseUrl === "string" && data.baseUrl.length > 0) {
    const extra = unknownKeys(data, DIRECT_KEYS);
    if (extra.length > 0) throw new Error(`${where}: unknown keys for direct config: ${extra.join(", ")}`);
    if (typeof data.apiKey !== "string" || data.apiKey.length === 0) {
      throw new Error(`${where}.apiKey: expected a non-empty string`);
    }
    if (typeof data.model !== "string" || data.model.length === 0) {
      throw new Error(`${where}.model: expected a non-empty string`);
    }
    const timeout = readRequestTimeoutMs(data, where);
    const firstTimeout = readFirstResponseTimeoutMs(data, where);
    const idleTimeout = readStreamIdleTimeoutMs(data, where);
    const fallbacks = readFallbackModels(data, where);
    const window = readContextWindowTokens(data, where);
    return {
      kind: "openai",
      baseUrl: data.baseUrl,
      apiKey: data.apiKey,
      model: data.model,
      ...(timeout !== undefined ? { requestTimeoutMs: timeout } : {}),
      ...(firstTimeout !== undefined ? { firstResponseTimeoutMs: firstTimeout } : {}),
      ...(idleTimeout !== undefined ? { streamIdleTimeoutMs: idleTimeout } : {}),
      ...(fallbacks !== undefined ? { fallbackModels: fallbacks } : {}),
      ...(window !== undefined ? { contextWindowTokens: window } : {}),
    };
  }

  throw new Error(`${where}: expected hubUrl+hubToken or baseUrl+apiKey+model`);
}

/** Load a model config file; an explicitly requested file must exist. */
export function loadModelConfigFile(path: string): ModelSource {
  if (!existsSync(path)) throw new Error(`model config not found: ${path}`);
  return parseModelConfig(readFileSync(path, "utf8"), `model config ${path}`);
}

export interface ResolveModelOptions {
  env?: Record<string, string | undefined>;
  /** Explicit `--model-config` path; missing file is an error, not a fallback. */
  explicitPath?: string;
  /** Home directory used for the default location (injectable for tests). */
  home?: string;
}

/**
 * Resolution order: env hub → env direct → config file → mock. The mock is the
 * last resort and callers must treat it as "no real model available".
 */
export function resolveModel(opts: ResolveModelOptions = {}): ModelResolution {
  const env = opts.env ?? process.env;

  const hubUrl = env.MODEL_HUB_URL;
  const hubToken = env.MODEL_HUB_TOKEN;
  if (hubUrl && hubToken) {
    const source: ModelHubSource = { kind: "hub", hubUrl, hubToken };
    const name = env.MODEL_NAME;
    if (name) source.model = name;
    return source;
  }

  const baseUrl = env.MODEL_HUB_BASE_URL;
  const apiKey = env.MODEL_HUB_API_KEY;
  const modelName = env.MODEL_NAME;
  if (baseUrl && apiKey && modelName) {
    return { kind: "openai", baseUrl, apiKey, model: modelName };
  }

  if (opts.explicitPath) return loadModelConfigFile(opts.explicitPath);

  const home = opts.home ?? homedir();
  const fallback = defaultModelConfigPath(home);
  if (existsSync(fallback)) return loadModelConfigFile(fallback);

  return { kind: "mock" };
}
