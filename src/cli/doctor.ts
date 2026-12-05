import { accessSync, constants, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultModelConfigPath, loadModelConfigFile, resolveModel } from "../model/config.js";

/**
 * `auriga doctor` — check the things a host needs before it drives auriga.
 *
 * Every check is local: nothing here opens a connection, so the command is
 * safe to run in a sandbox. Secrets are never printed: the model check reports
 * where the configuration came from and which endpoint it points at, not the
 * token or API key behind it.
 */

export type DoctorStatus = "ok" | "warn" | "fail";

export interface DoctorCheck {
  status: DoctorStatus;
  label: string;
  detail: string;
}

export interface DoctorOptions {
  env?: Record<string, string | undefined>;
  /** Home directory; injected so tests never touch the real `~/.auriga`. */
  home?: string;
  /** Explicit `--model-config` path; a missing file is a failure, not a fallback. */
  modelConfig?: string;
  nodeVersion?: string;
  /** `engines.node` from package.json, e.g. `>=22.0.0`. */
  engines?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  /** 0 when no check failed, 1 otherwise. */
  exitCode: number;
}

type Semver = [number, number, number];

function parseSemver(text: string): Semver | undefined {
  const match = text.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function atLeast(version: Semver, lower: Semver): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i]! > lower[i]!) return true;
    if (version[i]! < lower[i]!) return false;
  }
  return true;
}

function nodeCheck(opts: DoctorOptions): DoctorCheck {
  const label = "node";
  const version = opts.nodeVersion ?? process.versions.node;
  const engines = opts.engines ?? "";
  const lower = parseSemver(engines.replace(/^[^\d]*/, ""));
  if (!lower) {
    return { status: "warn", label, detail: `cannot read a lower bound from engines "${engines}" (running ${version})` };
  }
  const current = parseSemver(version);
  if (!current) {
    return { status: "warn", label, detail: `cannot parse the running version "${version}"` };
  }
  return atLeast(current, lower)
    ? { status: "ok", label, detail: `${version} satisfies ${engines}` }
    : { status: "fail", label, detail: `${version} is below ${engines}; upgrade Node` };
}

/** Where the model configuration came from; never the credential itself. */
function modelSourceLabel(
  env: Record<string, string | undefined>,
  home: string,
  explicitPath: string | undefined,
): string {
  if (explicitPath !== undefined) return `file ${explicitPath}`;
  if (env.MODEL_HUB_URL && env.MODEL_HUB_TOKEN) return "env MODEL_HUB_URL";
  if (env.MODEL_HUB_BASE_URL && env.MODEL_HUB_API_KEY && env.MODEL_NAME) return "env MODEL_HUB_BASE_URL";
  return `file ${defaultModelConfigPath(home)}`;
}

function modelCheck(opts: DoctorOptions): DoctorCheck {
  const label = "model config";
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  try {
    // An explicitly requested file is checked as given: env must not hide a
    // path the caller asked about, and a missing file is a failure.
    const resolved =
      opts.modelConfig !== undefined
        ? loadModelConfigFile(opts.modelConfig)
        : resolveModel({ env, home });
    if (resolved.kind === "mock") {
      return {
        status: "fail",
        label,
        detail:
          "no model configured; set MODEL_HUB_URL + MODEL_HUB_TOKEN, MODEL_HUB_BASE_URL + MODEL_HUB_API_KEY + MODEL_NAME, " +
          `or write ${defaultModelConfigPath(home)}`,
      };
    }
    const endpoint = resolved.kind === "hub" ? resolved.hubUrl : resolved.baseUrl;
    const source = modelSourceLabel(env, home, opts.modelConfig);
    return { status: "ok", label, detail: `${resolved.kind} from ${source} → ${endpoint}` };
  } catch (err) {
    return { status: "fail", label, detail: err instanceof Error ? err.message : String(err) };
  }
}

function sessionDirCheck(opts: DoctorOptions): DoctorCheck {
  const label = "session dir";
  const home = opts.home ?? homedir();
  const dir = join(home, ".auriga", "sessions");
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return { status: "ok", label, detail: `writable: ${dir}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { status: "fail", label, detail: `not writable: ${dir} (${message})` };
  }
}

/**
 * Run every check. The MCP config, settings.json, hooks and ACP self-test
 * checks arrive with H3, H5 and H2, when the flags and files they inspect exist.
 */
export function runDoctor(opts: DoctorOptions = {}): DoctorReport {
  const checks = [nodeCheck(opts), modelCheck(opts), sessionDirCheck(opts)];
  return { checks, exitCode: checks.some((c) => c.status === "fail") ? 1 : 0 };
}

/** One line per check: `[ok] label: detail`. */
export function formatDoctorReport(report: DoctorReport): string {
  return `${report.checks.map((c) => `[${c.status}] ${c.label}: ${c.detail}`).join("\n")}\n`;
}
