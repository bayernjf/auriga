import { join, relative } from "node:path";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { LocalBackend, backendForContext, type ExecutionBackend } from "../../execution/index.js";

/**
 * Directories that are never walked. They hold dependencies or build output, so
 * a match inside them is almost always noise; a caller that really needs one can
 * pass it as the search root instead of `.`.
 */
const SKIP_DIRS = new Set([
  ".git",
  ".next",
  ".turbo",
  ".cache",
  "node_modules",
  "dist",
  "build",
  "coverage",
]);

/** Oversized files are skipped: a minified bundle would only produce noise. */
const MAX_FILE_BYTES = 1024 * 1024;
/** One generated line can be megabytes long, so a matched line is clipped. */
const MAX_LINE_CHARS = 240;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

export interface SearchHit {
  /** Path relative to the display base (the tool passes the working directory). */
  path: string;
  line: number;
  text: string;
}

export interface SearchRequest {
  /** Absolute directory or file to search. */
  root: string;
  /** Base for the reported paths. */
  base: string;
  pattern: string;
  regex: boolean;
  ignoreCase: boolean;
  limit: number;
  signal?: AbortSignal;
  /** Backend used for reads; defaults to a LocalBackend rooted at `base`. */
  backend?: ExecutionBackend;
}

function matcherFor(request: Pick<SearchRequest, "pattern" | "regex" | "ignoreCase">): (line: string) => boolean {
  if (!request.regex) {
    const needle = request.ignoreCase ? request.pattern.toLowerCase() : request.pattern;
    return (line) => {
      const haystack = request.ignoreCase ? line.toLowerCase() : line;
      return haystack.includes(needle);
    };
  }
  let re: RegExp;
  try {
    re = new RegExp(request.pattern, request.ignoreCase ? "i" : "");
  } catch (e) {
    throw new Error(`invalid regex: ${(e as Error).message}`);
  }
  return (line) => re.test(line);
}

/**
 * Depth-first walk in name order, so two runs over the same tree report the same
 * matches in the same order. Symlinks are not followed: a link can point outside
 * the working directory, which is exactly what the path guard exists to stop.
 */
async function* walk(dir: string, backend: ExecutionBackend, signal?: AbortSignal): AsyncGenerator<string> {
  let entries;
  try {
    entries = (await backend.readDir(dir)).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return;
  }
  for (const entry of entries) {
    if (signal?.aborted) return;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walk(abs, backend, signal);
    } else if (entry.isFile()) {
      yield abs;
    }
  }
}

function clip(line: string): string {
  const trimmed = line.replace(/\r$/, "").trimEnd();
  return trimmed.length > MAX_LINE_CHARS ? `${trimmed.slice(0, MAX_LINE_CHARS)}…` : trimmed;
}

async function searchFile(
  file: string,
  request: SearchRequest,
  backend: ExecutionBackend,
  match: (line: string) => boolean,
  hits: SearchHit[],
): Promise<boolean> {
  const info = await backend.stat(file);
  if (info.size > MAX_FILE_BYTES) return false;
  const buffer = await backend.read(file, { encoding: "buffer" });
  // A NUL byte in the first block is the cheap binary test; decoding a binary
  // file would produce matches on noise.
  if (buffer.subarray(0, 8192).includes(0)) return false;
  const lines = buffer.toString("utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (!match(lines[i] ?? "")) continue;
    if (hits.length >= request.limit) return true; // one match past the cap
    hits.push({ path: relative(request.base, file) || file, line: i + 1, text: clip(lines[i] ?? "") });
  }
  return false;
}

/** Search the working tree, stopping at `limit` matches. */
export async function searchFiles(request: SearchRequest): Promise<{ hits: SearchHit[]; truncated: boolean }> {
  const match = matcherFor(request);
  const hits: SearchHit[] = [];
  const backend = request.backend ?? new LocalBackend({ workspaceRoot: request.base });
  const info = await backend.stat(request.root);
  if (info.isFile()) {
    const truncated = await searchFile(request.root, request, backend, match, hits);
    return { hits, truncated };
  }
  let truncated = false;
  for await (const file of walk(request.root, backend, request.signal)) {
    if (request.signal?.aborted) break;
    if (await searchFile(file, request, backend, match, hits)) {
      truncated = true;
      break;
    }
  }
  return { hits, truncated };
}

export const searchFilesTool: Tool = {
  name: "search_files",
  description:
    "Search file contents inside the working directory (literal text by default, or a regular expression) " +
    "and report one match per line as path:line:text. Skips .git, node_modules, dist, build, coverage, " +
    "files over 1 MB and binary files. Use it before read_dir when you are looking for where something lives.",
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Text or regular expression to look for." },
      path: {
        type: "string",
        description: "File or directory to search, relative to the working directory. Defaults to .",
      },
      regex: { type: "boolean", description: "Treat pattern as a JavaScript regular expression. Defaults to false." },
      ignore_case: { type: "boolean", description: "Case-insensitive match. Defaults to false." },
      max_results: { type: "integer", description: "Stop after this many matches. Defaults to 100, at most 1000." },
    },
    required: ["pattern"],
  },
  dangerLevel: 0,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { pattern, path = ".", regex, ignore_case, max_results } = input as {
      pattern?: unknown;
      path?: unknown;
      regex?: unknown;
      ignore_case?: unknown;
      max_results?: unknown;
    };
    if (typeof pattern !== "string" || pattern === "") {
      return { ok: false, output: "", truncated: false, error: "pattern must be a non-empty string" };
    }
    if (typeof path !== "string") {
      return { ok: false, output: "", truncated: false, error: "path must be a string" };
    }
    if (regex !== undefined && typeof regex !== "boolean") {
      return { ok: false, output: "", truncated: false, error: "regex must be a boolean" };
    }
    if (ignore_case !== undefined && typeof ignore_case !== "boolean") {
      return { ok: false, output: "", truncated: false, error: "ignore_case must be a boolean" };
    }
    if (max_results !== undefined && (typeof max_results !== "number" || !Number.isInteger(max_results) || max_results < 1)) {
      return { ok: false, output: "", truncated: false, error: "max_results must be a positive integer" };
    }
    const limit = Math.min(max_results ?? DEFAULT_LIMIT, MAX_LIMIT);
    const abs = resolveWithinCwd(ctx.cwd, path);
    if (!abs) {
      return { ok: false, output: "", truncated: false, error: `path outside cwd: ${path}` };
    }
    try {
      const { hits, truncated } = await searchFiles({
        root: abs,
        base: ctx.cwd,
        backend: backendForContext(ctx),
        pattern,
        regex: regex ?? false,
        ignoreCase: ignore_case ?? false,
        limit,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      if (hits.length === 0) {
        return { ok: true, output: `no matches for ${pattern}`, truncated: false };
      }
      const body = hits.map((hit) => `${hit.path}:${hit.line}: ${hit.text}`).join("\n");
      if (truncated) {
        return { ok: true, output: `${body}\n… stopped at ${hits.length} matches (raise max_results to see more)`, truncated: true };
      }
      return { ok: true, output: body, truncated: false };
    } catch (e) {
      return { ok: false, output: "", truncated: false, error: (e as Error).message };
    }
  },
};
