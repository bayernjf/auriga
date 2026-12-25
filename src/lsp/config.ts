import { readFileSync } from "node:fs";

/**
 * LSP server configuration (design 18 §6 AU-86): TypeScript works out of the
 * box when `--lsp` is on; other languages are enabled through `--lsp-config`.
 * A missing server is never an error — the caller skips diagnostics.
 */

export interface LspServerSpec {
  name: string;
  command: string;
  args: string[];
  /** Extensions including the dot, lower-case. */
  extensions: string[];
  /** Extension → LSP languageId; defaults to the extension without its dot. */
  languageIds?: Record<string, string>;
  /** initialize / shutdown request timeout, ms. */
  timeoutMs?: number;
  /** How long to wait for publishDiagnostics after didOpen/didChange, ms. */
  diagnosticsTimeoutMs?: number;
  initializationOptions?: unknown;
}

export const DEFAULT_LSP_TIMEOUT_MS = 5_000;
export const DEFAULT_LSP_DIAGNOSTICS_TIMEOUT_MS = 4_000;

/** Built-in TypeScript/JavaScript profile; requires `typescript-language-server` on PATH or node_modules/.bin. */
export const TYPESCRIPT_LSP_SERVER: LspServerSpec = {
  name: "typescript",
  command: "typescript-language-server",
  args: ["--stdio"],
  extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
  languageIds: {
    ".ts": "typescript",
    ".tsx": "typescriptreact",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "javascript",
    ".jsx": "javascriptreact",
    ".mjs": "javascript",
    ".cjs": "javascript",
  },
};

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function stringList(value: unknown, where: string, requireNonEmpty = false): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && v.trim() !== "")) {
    throw new Error(`${where}: expected an array of non-empty strings`);
  }
  if (requireNonEmpty && value.length === 0) throw new Error(`${where}: must not be empty`);
  return value as string[];
}

function positiveNumber(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${where}: expected a positive number`);
  }
  return value;
}

/** Validate one server entry from an `--lsp-config` file. */
export function parseLspServerSpec(data: unknown, where: string): LspServerSpec {
  if (!isRecord(data)) throw new Error(`${where}: expected an object`);
  if (typeof data.name !== "string" || data.name.trim() === "") throw new Error(`${where}.name: expected a non-empty string`);
  if (typeof data.command !== "string" || data.command.trim() === "") {
    throw new Error(`${where}.command: expected a non-empty string`);
  }
  const args = data.args === undefined ? [] : stringList(data.args, `${where}.args`);
  const extensions = stringList(data.extensions, `${where}.extensions`, true).map((ext) => {
    if (!ext.startsWith(".")) throw new Error(`${where}.extensions: expected extensions like ".py"`);
    return ext.toLowerCase();
  });
  let languageIds: Record<string, string> | undefined;
  if (data.languageIds !== undefined) {
    if (!isRecord(data.languageIds)) throw new Error(`${where}.languageIds: expected an object`);
    languageIds = {};
    for (const [ext, lang] of Object.entries(data.languageIds)) {
      if (typeof lang !== "string" || lang.trim() === "") {
        throw new Error(`${where}.languageIds.${ext}: expected a non-empty string`);
      }
      languageIds[ext.toLowerCase()] = lang;
    }
  }
  const spec: LspServerSpec = {
    name: data.name,
    command: data.command,
    args,
    extensions,
    ...(languageIds !== undefined ? { languageIds } : {}),
  };
  if (data.timeoutMs !== undefined) spec.timeoutMs = positiveNumber(data.timeoutMs, `${where}.timeoutMs`);
  if (data.diagnosticsTimeoutMs !== undefined) {
    spec.diagnosticsTimeoutMs = positiveNumber(data.diagnosticsTimeoutMs, `${where}.diagnosticsTimeoutMs`);
  }
  if (data.initializationOptions !== undefined) spec.initializationOptions = data.initializationOptions;
  return spec;
}

/** Parse the `--lsp-config` JSON document: `{ "servers": [ ... ] }`. */
export function parseLspConfig(data: unknown, where = "lsp-config"): LspServerSpec[] {
  if (!isRecord(data) || !Array.isArray(data.servers)) {
    throw new Error(`${where}: expected an object with a "servers" array`);
  }
  return data.servers.map((entry, i) => parseLspServerSpec(entry, `${where}.servers[${i}]`));
}

/** Read `--lsp-config` if given. Extra servers come first so they can override built-ins by extension. */
export function loadLspServers(configPath?: string): LspServerSpec[] {
  const extra = configPath === undefined ? [] : parseLspConfig(JSON.parse(readFileSync(configPath, "utf8")) as unknown, configPath);
  return [...extra, TYPESCRIPT_LSP_SERVER];
}

/** First server that claims this extension, or undefined (skip diagnostics). */
export function selectLspServer(servers: readonly LspServerSpec[], ext: string): LspServerSpec | undefined {
  const lower = ext.toLowerCase();
  return servers.find((server) => server.extensions.includes(lower));
}