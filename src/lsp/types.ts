/**
 * Post-edit LSP diagnostics (design 18 §6, AU-86). The contract is intentionally
 * tiny: the loop only knows a provider that returns diagnostics for a file it
 * just edited, and never imports the language-server client itself.
 */

export type DiagnosticSeverity = "error" | "warning" | "info" | "hint";

/** One diagnostic, with 1-based line and column for human-facing messages. */
export interface LspDiagnosticItem {
  line: number;
  column: number;
  severity: DiagnosticSeverity;
  message: string;
  source?: string;
}

export interface DiagnosticsResult {
  /** Relative path as passed to the edit tool. */
  path: string;
  server: string;
  /** Diagnostics shown to the model, capped by the service. */
  diagnostics: LspDiagnosticItem[];
  /** Diagnostic count before the display cap. */
  total: number;
  /** Waiting for publishDiagnostics hit the deadline. */
  timedOut?: boolean;
  /** The server could not start or failed mid-request (never thrown). */
  error?: string;
}

export interface DiagnosticsProvider {
  diagnose(path: string, signal?: AbortSignal): Promise<DiagnosticsResult | undefined>;
}