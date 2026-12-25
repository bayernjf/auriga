import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveWithinCwd } from "../tools/path.js";
import { LspClient, type LspRawDiagnostic } from "./client.js";
import { selectLspServer, type LspServerSpec } from "./config.js";
import type { DiagnosticSeverity, DiagnosticsProvider, DiagnosticsResult, LspDiagnosticItem } from "./types.js";

/**
 * Turns `write_file` / `edit_file` outcomes into LSP diagnostics (design 18 §6
 * AU-86). One service owns the language-server processes of one workspace; the
 * loop calls `diagnose` after a successful edit and `close` when the session
 * ends. Every path is resolved through `resolveWithinCwd`, so diagnostics can
 * only open files inside the workspace, the same boundary as the edit tools.
 */

export interface LspDiagnosticsServiceOptions {
  cwd: string;
  servers: readonly LspServerSpec[];
  /** Maximum diagnostics handed to the model per edit (default 20). */
  maxDiagnostics?: number;
}

const SEVERITY: Record<number, DiagnosticSeverity> = {
  1: "error",
  2: "warning",
  3: "info",
  4: "hint",
};

function severityOf(value: unknown): DiagnosticSeverity {
  return typeof value === "number" ? (SEVERITY[value] ?? "info") : "error";
}

export function toDiagnosticItems(raw: readonly LspRawDiagnostic[]): LspDiagnosticItem[] {
  const items: LspDiagnosticItem[] = [];
  for (const d of raw) {
    const message = typeof d.message === "string" ? d.message.trim() : "";
    if (!message) continue;
    const line = typeof d.range?.start?.line === "number" ? d.range.start.line + 1 : 1;
    const column = typeof d.range?.start?.character === "number" ? d.range.start.character + 1 : 1;
    items.push({
      line,
      column,
      severity: severityOf(d.severity),
      message,
      ...(typeof d.source === "string" && d.source ? { source: d.source } : {}),
    });
  }
  return items;
}

export class LspDiagnosticsService implements DiagnosticsProvider {
  private cwd: string;
  private servers: readonly LspServerSpec[];
  private maxDiagnostics: number;
  private clients = new Map<string, LspClient>();
  private unavailable = new Set<string>();
  private closed = false;

  constructor(options: LspDiagnosticsServiceOptions) {
    this.cwd = options.cwd;
    this.servers = options.servers;
    this.maxDiagnostics = options.maxDiagnostics ?? 20;
  }

  async diagnose(path: string, signal?: AbortSignal): Promise<DiagnosticsResult | undefined> {
    if (this.closed || signal?.aborted) return undefined;
    const spec = selectLspServer(this.servers, extname(path));
    if (!spec) return undefined;
    if (this.unavailable.has(spec.name)) return undefined;
    // Only files inside the workspace are diagnosed; `..` and symlink escapes
    // are refused before any language server sees the path.
    const abs = resolveWithinCwd(this.cwd, path);
    if (!abs) return undefined;
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      return undefined;
    }
    const ext = extname(path).toLowerCase();
    const languageId = spec.languageIds?.[ext] ?? (ext.replace(/^\./, "") || "plaintext");
    const uri = pathToFileURL(abs).href;

    let client = this.clients.get(spec.name);
    let starting = false;
    if (client && !client.isAlive()) {
      await client.close().catch(() => undefined);
      this.clients.delete(spec.name);
      client = undefined;
    }
    if (!client) {
      client = new LspClient({ spec, cwd: this.cwd });
      this.clients.set(spec.name, client);
      starting = true;
    }

    try {
      if (starting) await client.initialize();
      const before = client.diagnosticSeq(uri);
      client.updateDocument(uri, languageId, text);
      const wait = await client.waitForDiagnostics(
        uri,
        before,
        spec.diagnosticsTimeoutMs ?? 4_000,
        signal,
      );
      const all = toDiagnosticItems(wait.diagnostics).sort(
        (a, b) => a.line - b.line || a.column - b.column,
      );
      const diagnostics = all.slice(0, this.maxDiagnostics);
      return {
        path,
        server: spec.name,
        diagnostics,
        total: all.length,
        ...(wait.timedOut ? { timedOut: true } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await client.close().catch(() => undefined);
      this.clients.delete(spec.name);
      if (signal?.aborted || /aborted/i.test(message)) return undefined;
      if (starting) {
        // A missing server (or one that cannot even initialize) is skipped for
        // the rest of the run; report the first failure once and never block edits.
        this.unavailable.add(spec.name);
        const missing = /ENOENT|not found|spawn/i.test(message);
        if (missing) return undefined;
      }
      return { path, server: spec.name, diagnostics: [], total: 0, error: message };
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const client of this.clients.values()) {
      await client.close().catch(() => undefined);
    }
    this.clients.clear();
  }
}