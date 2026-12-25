import { lstat, readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { estimateTokens } from "./budget.js";

/**
 * A lightweight, dependency-free repository index. It deliberately extracts
 * declarations rather than building an AST: unsupported or partially edited
 * files simply contribute fewer symbols and never fail the agent run.
 */
export interface RepoMapOptions {
  /** Hard ceiling for the rendered section, including its header/omission note. */
  maxTokens?: number;
  /** Maximum symbols retained after relevance ranking. */
  maxSymbols?: number;
  /** Maximum source files read in one session. */
  maxFiles?: number;
  /** Maximum bytes read from one source file. */
  maxFileBytes?: number;
}

export interface RepoSymbol {
  path: string;
  line: number;
  kind: string;
  name: string;
}

export interface RepoMapReport {
  text: string;
  query: string;
  scannedFiles: number;
  totalSymbols: number;
  includedSymbols: number;
  omittedSymbols: number;
  omittedFiles: number;
  estimatedTokens: number;
}

export const DEFAULT_REPO_MAP_OPTIONS = {
  maxTokens: 2048,
  maxSymbols: 250,
  maxFiles: 2000,
  maxFileBytes: 256 * 1024,
} as const;

const IGNORED_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "coverage", ".next", ".nuxt",
  "target", "vendor", ".venv", "venv", "__pycache__", ".auriga", ".cache",
]);

interface LanguageRule {
  extensions: readonly string[];
  patterns: readonly { kind: string; pattern: RegExp }[];
}

const RULES: readonly LanguageRule[] = [
  {
    extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
    patterns: [
      { kind: "interface", pattern: /^\s*(?:export\s+)?(?:default\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
      { kind: "type", pattern: /^\s*(?:export\s+)?(?:default\s+)?type\s+([A-Za-z_$][\w$]*)/ },
      { kind: "class", pattern: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
      { kind: "enum", pattern: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
      { kind: "function", pattern: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
      { kind: "const", pattern: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/ },
      { kind: "method", pattern: /^\s{2,}(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?::[^={]+)?\{/ },
    ],
  },
  {
    extensions: [".py"],
    patterns: [
      { kind: "class", pattern: /^class\s+([A-Za-z_]\w*)/ },
      { kind: "function", pattern: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    extensions: [".go"],
    patterns: [
      { kind: "function", pattern: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/ },
      { kind: "type", pattern: /^type\s+([A-Za-z_]\w*)/ },
      { kind: "var", pattern: /^(?:var|const)\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    extensions: [".rs"],
    patterns: [
      { kind: "function", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/ },
      { kind: "struct", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/ },
      { kind: "enum", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/ },
      { kind: "trait", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/ },
      { kind: "module", pattern: /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/ },
    ],
  },
  {
    extensions: [".java", ".kt", ".cs"],
    patterns: [
      { kind: "class", pattern: /^\s*(?:(?:public|private|protected|internal|abstract|final|static|sealed)\s+)*(?:class|record)\s+([A-Za-z_$]\w*)/ },
      { kind: "interface", pattern: /^\s*(?:(?:public|private|protected|internal)\s+)*interface\s+([A-Za-z_$]\w*)/ },
      { kind: "method", pattern: /^\s{2,}(?:(?:public|private|protected|internal|static|final|abstract|async|virtual|override)\s+)*(?:<[^>]+>\s*)?[\w$<>\[\],?]+\s+([A-Za-z_$]\w*)\s*\([^;]*\)\s*(?:throws[^{]+)?\{/ },
    ],
  },
  {
    extensions: [".c", ".h", ".cc", ".cpp", ".hpp"],
    patterns: [
      { kind: "function", pattern: /^(?:static\s+)?(?:inline\s+)?[\w\s*]+\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*\{/ },
      { kind: "type", pattern: /^(?:typedef\s+)?(?:struct|enum|union)\s+([A-Za-z_]\w*)/ },
    ],
  },
];

const NON_SYMBOL_NAMES = new Set([
  "if", "for", "while", "switch", "catch", "with", "return", "else", "do",
  "try", "function", "class", "struct", "enum", "interface", "new", "super",
]);

function ruleFor(path: string): LanguageRule | undefined {
  const extension = extname(path).toLowerCase();
  return RULES.find((rule) => rule.extensions.includes(extension));
}

export function extractSymbols(path: string, content: string): RepoSymbol[] {
  const rule = ruleFor(path);
  if (!rule) return [];
  const symbols: RepoSymbol[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    // Fast rejection keeps the common case (blank/comment/import) cheap.
    if (!/^\s*(?:[A-Za-z_$@]|\/\/|#)/.test(line)) continue;
    for (const { kind, pattern } of rule.patterns) {
      const match = pattern.exec(line);
      if (!match?.[1]) continue;
      const name = match[1];
      if (NON_SYMBOL_NAMES.has(name)) continue;
      const key = `${index + 1}:${kind}:${name}`;
      if (!seen.has(key)) {
        seen.add(key);
        symbols.push({ path, line: index + 1, kind, name });
      }
      break;
    }
  }
  return symbols;
}

function queryTokens(query: string): string[] {
  const expanded = query.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return [...new Set(expanded.toLowerCase().split(/[^a-z0-9_$-]+/).filter((token) => token.length > 2))];
}

function scoreSymbol(symbol: RepoSymbol, query: string, tokens: readonly string[]): number {
  const path = symbol.path.toLowerCase();
  const compactPath = path.replace(/[^a-z0-9]/g, "");
  const base = path.split("/").pop() ?? path;
  const name = symbol.name.toLowerCase();
  let score = 0;
  if (query && path.includes(query)) score += 20;
  if (query && base.includes(query)) score += 16;
  if (name === query) score += 18;
  if (query.startsWith(name) && name.length > 3) score += 25;
  if (name.includes(query) && query.length > 2) score += 8;
  for (const token of tokens) {
    if (path.includes(token)) score += 2;
    if (compactPath.includes(token)) score += 3;
    if (name.startsWith(token)) score += 8;
    else if (name.includes(token)) score += 5;
  }
  // Exported-looking declarations win otherwise-equal ties in JS/TS.
  if (/^[A-Z]/.test(symbol.name)) score += 1;
  return score;
}

function render(
  symbols: readonly RepoSymbol[],
  query: string,
  options: Required<RepoMapOptions>,
  scannedFiles: number,
  omittedFiles: number,
): RepoMapReport {
  const totalSymbols = symbols.length;
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = queryTokens(query);
  const ranked = [...symbols].sort((a, b) =>
    scoreSymbol(b, normalizedQuery, tokens) - scoreSymbol(a, normalizedQuery, tokens)
    || a.path.localeCompare(b.path) || a.line - b.line || a.name.localeCompare(b.name),
  );
  const selected: RepoSymbol[] = [];
  let used = 0;
  for (const symbol of ranked) {
    if (selected.length >= options.maxSymbols) break;
    const row = `${symbol.path}:${symbol.line} ${symbol.kind} ${symbol.name}`;
    const cost = estimateTokens(row + "\n");
    const suffix = `\n[auriga repo map] omitted ${totalSymbols - selected.length - 1} more symbol(s); use search_files/read_file for details.`;
    if (used + cost + estimateTokens(suffix) > options.maxTokens) break;
    selected.push(symbol);
    used += cost;
  }
  const compose = (rows: readonly RepoSymbol[]): string => {
    if (rows.length === 0) return "";
    const omitted = totalSymbols - rows.length;
    const notes: string[] = [];
    if (omitted > 0) notes.push(`omitted ${omitted} more symbol(s); use search_files/read_file for details.`);
    if (omittedFiles > 0) notes.push(`omitted ${omittedFiles} unread file(s) at the scan limit.`);
    const heading = `Repository map (${rows.length}/${totalSymbols} symbols, ${scannedFiles} files; ranked for the current goal):`;
    return [
      heading,
      ...rows.map((symbol) => `${symbol.path}:${symbol.line} ${symbol.kind} ${symbol.name}`),
      ...(notes.length ? [`[auriga repo map] ${notes.join(" ")}`] : []),
    ].join("\n");
  };
  // The selection pass is optimistic; header and scan-limit notes also count.
  // Trim until the final rendered section truly fits the hard ceiling.
  while (selected.length > 0 && estimateTokens(compose(selected)) > options.maxTokens) selected.pop();
  const text = compose(selected);
  const omittedSymbols = totalSymbols - selected.length;
  return {
    text,
    query,
    scannedFiles,
    totalSymbols,
    includedSymbols: selected.length,
    omittedSymbols,
    omittedFiles,
    estimatedTokens: estimateTokens(text),
  };
}

export class RepositoryMap {
  private readonly root: string;
  private readonly options: Required<RepoMapOptions>;
  private symbols?: RepoSymbol[];
  private scannedFiles = 0;
  private omittedFiles = 0;
  private indexing?: Promise<void>;

  constructor(cwd: string, options: RepoMapOptions = {}) {
    this.root = resolve(cwd);
    this.options = { ...DEFAULT_REPO_MAP_OPTIONS, ...options };
  }

  private async index(): Promise<void> {
    if (this.symbols) return;
    if (this.indexing) return this.indexing;
    this.indexing = this.scan().catch(() => {
      // Context enrichment is best-effort. A permission error or unreadable
      // tree must never prevent the model loop from starting.
      this.symbols = [];
      this.scannedFiles = 0;
      this.omittedFiles = 0;
    });
    return this.indexing;
  }

  private async scan(): Promise<void> {
    const symbols: RepoSymbol[] = [];
    let scannedFiles = 0;
    let omittedFiles = 0;
    const visit = async (directory: string): Promise<void> => {
      if (scannedFiles >= this.options.maxFiles) {
        omittedFiles++;
        return;
      }
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch {
        omittedFiles++;
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (scannedFiles >= this.options.maxFiles) {
          omittedFiles++;
          continue;
        }
        const absolute = join(directory, entry.name);
        const path = relative(this.root, absolute).split(sep).join("/");
        if (entry.isSymbolicLink()) {
          omittedFiles++;
          continue;
        }
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
          await visit(absolute);
          continue;
        }
        if (!entry.isFile() || !ruleFor(entry.name)) continue;
        scannedFiles++;
        try {
          const info = await lstat(absolute);
          if (info.size > this.options.maxFileBytes) {
            omittedFiles++;
            continue;
          }
          const content = await readFile(absolute, "utf8");
          symbols.push(...extractSymbols(path, content));
        } catch {
          omittedFiles++;
        }
      }
    };
    await visit(this.root);
    this.symbols = symbols;
    this.scannedFiles = scannedFiles;
    this.omittedFiles = omittedFiles;
  }

  async build(query: string): Promise<RepoMapReport> {
    await this.index();
    return render(this.symbols ?? [], query, this.options, this.scannedFiles, this.omittedFiles);
  }
}

export function latestUserQuery(messages: readonly { role: string; content: string }[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "user" && message.content.trim()) return message.content.trim();
  }
  return "";
}
