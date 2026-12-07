import { spawn } from "node:child_process";
import type {
  HookCommand,
  HookDecision,
  HookEventName,
  HookSessionInfo,
  HookSettings,
} from "./types.js";

const DEFAULT_TIMEOUT_SECONDS = 60;

export interface HookRunnerOptions extends HookSessionInfo {
  env?: NodeJS.ProcessEnv;
  /** Diagnostics from a bad hook; defaults to stderr. */
  onWarning?: (message: string) => void;
  defaultTimeoutSeconds?: number;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Read the two decision shapes hosts actually send (Claude Code / Orca). */
export function decisionFrom(event: HookEventName, raw: unknown): HookDecision {
  if (!isRecord(raw)) return {};
  const hso = isRecord(raw.hookSpecificOutput) ? raw.hookSpecificOutput : undefined;

  if (event === "PreToolUse" && hso) {
    const value = hso.permissionDecision;
    if (value === "allow" || value === "deny") {
      const reason = typeof hso.permissionDecisionReason === "string" ? hso.permissionDecisionReason : undefined;
      return { decision: value, ...(reason !== undefined ? { reason } : {}) };
    }
  }

  if (event === "PermissionRequest" && hso) {
    const decision = isRecord(hso.decision) ? hso.decision : undefined;
    const behavior = decision?.behavior;
    if (behavior === "allow" || behavior === "deny") {
      const reason =
        typeof decision?.reason === "string"
          ? decision.reason
          : typeof decision?.message === "string"
            ? decision.message
            : undefined;
      return { decision: behavior, ...(reason !== undefined ? { reason } : {}) };
    }
  }

  if ((event === "Stop" || event === "UserPromptSubmit") && raw.decision === "block") {
    const reason = typeof raw.reason === "string" ? raw.reason : undefined;
    return { decision: "block", ...(reason !== undefined ? { reason } : {}) };
  }

  return {};
}

export class HookRunner {
  private readonly settings: HookSettings;
  private readonly options: HookRunnerOptions;
  private session: HookSessionInfo;

  constructor(settings: HookSettings, options: HookRunnerOptions) {
    this.settings = settings;
    this.options = options;
    this.session = {
      sessionId: options.sessionId,
      transcriptPath: options.transcriptPath,
      cwd: options.cwd,
      permissionMode: options.permissionMode,
    };
  }

  /** The CLI learns the run id and log path after assembling the runtime. */
  setSession(info: Partial<HookSessionInfo>): void {
    this.session = { ...this.session, ...info };
  }

  /** Run matching commands for one event; a deny/block wins over an allow. */
  async run(
    event: HookEventName,
    payload: Record<string, unknown>,
    subject?: string,
  ): Promise<HookDecision> {
    const matchers = this.settings[event];
    if (!matchers || matchers.length === 0) return {};

    const base = {
      session_id: this.session.sessionId,
      transcript_path: this.session.transcriptPath,
      cwd: this.session.cwd,
      hook_event_name: event,
      permission_mode: this.session.permissionMode,
      ...payload,
    };
    let allow: HookDecision | undefined;

    for (const matcher of matchers) {
      if (matcher.matcher !== undefined) {
        if (subject === undefined || !new RegExp(matcher.matcher).test(subject)) continue;
      }
      for (const command of matcher.hooks) {
        const result = await this.runCommand(event, command, base);
        if (result.decision === "deny" || result.decision === "block") return result;
        if (result.decision === "allow") allow = result;
      }
    }
    return allow ?? {};
  }

  private async runCommand(
    event: HookEventName,
    hook: HookCommand,
    payload: Record<string, unknown>,
  ): Promise<HookDecision> {
    const timeoutMs = (hook.timeout ?? this.options.defaultTimeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
    const stdout = await new Promise<{ out: string; err: string; code: number | null; timedOut: boolean }>(
      (resolve) => {
        const child = spawn("sh", ["-c", hook.command], {
          cwd: this.options.cwd,
          env: this.options.env ?? process.env,
          stdio: ["pipe", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        let settled = false;
        let timedOut = false;
        const finish = (code: number | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ out, err, code, timedOut });
        };
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
          finish(null);
        }, timeoutMs);
        child.stdout.on("data", (d: Buffer) => {
          out += d.toString();
        });
        child.stderr.on("data", (d: Buffer) => {
          err += d.toString();
        });
        child.on("error", (error) => {
          err += error.message;
          finish(null);
        });
        child.on("close", (code) => finish(code));
        // Compact JSON on stdin is the compatibility contract Orca relies on.
        child.stdin.end(JSON.stringify(payload));
      },
    );

    if (stdout.timedOut) {
      this.warn(`[hooks] ${event} timed out after ${timeoutMs / 1000}s`);
      return {};
    }
    if (stdout.code !== 0) {
      const detail = stdout.err.trim();
      this.warn(`[hooks] ${event} exited ${stdout.code ?? "unknown"}${detail ? `: ${detail}` : ""}`);
      return {};
    }
    if (stdout.err.trim()) this.warn(`[hooks] ${event}: ${stdout.err.trim()}`);

    const text = stdout.out.trim();
    if (!text) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.warn(`[hooks] ${event} produced non-JSON stdout`);
      return {};
    }
    return decisionFrom(event, parsed);
  }

  private warn(message: string): void {
    (this.options.onWarning ?? ((m: string) => process.stderr.write(`${m}\n`)))(message);
  }
}
