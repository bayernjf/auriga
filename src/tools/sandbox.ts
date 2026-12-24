import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Opt-in workspace sandbox for `run_shell` (design 16 §4, design 17 §6).
 *
 * `sandbox-exec` wraps the shell in an SBPL profile: files outside the
 * workspace stay readable (the agent needs to read sources) but not writable,
 * and network is denied unless explicitly allowed. Opt-in because `npm install`
 * and `git fetch` would otherwise fail with a surprise; non-macOS platforms
 * pass through with one stderr note.
 */

export interface SandboxOptions {
  mode: "workspace";
  allowNetwork: boolean;
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function sandboxAvailable(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" && existsSync(SANDBOX_EXEC);
}

let unavailableNoted = false;

/** Tell the user once that the sandbox is not available on this platform. */
export function noteSandboxUnavailable(): void {
  if (unavailableNoted) return;
  unavailableNoted = true;
  process.stderr.write("[sandbox] not available on this platform; running without isolation\n");
}

/** Test hook: let the next process print the platform note again. */
export function resetSandboxNoteForTest(): void {
  unavailableNoted = false;
}

/** Escape a string literal for an SBPL filter. */
export function escapeSchemeString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export interface SandboxProfileOptions {
  cwd: string;
  allowNetwork: boolean;
  home?: string;
  /** Extra writable directories (defaults: /tmp, /private/tmp, <home>/.auriga). */
  writableDirs?: string[];
}

/**
 * SBPL profile. Rule order matters: in SBPL the **last matching rule wins**,
 * so the broad deny comes before the narrow allow subpaths.
 */
/**
 * SBPL subpaths match the canonical path the kernel sees, so `/var/folders`
 * (a symlink to `/private/var/folders` on macOS) never matches a raw path.
 * Canonicalise every writable path before putting it in the profile.
 */
function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export function buildSandboxProfile(options: SandboxProfileOptions): string {
  const home = options.home ?? homedir();
  const writable = options.writableDirs ?? [
    options.cwd,
    "/private/tmp",
    "/tmp",
    join(home, ".auriga"),
  ];
  const lines: string[] = ["(version 1)", "(allow default)"];
  if (!options.allowNetwork) lines.push("(deny network*)");
  lines.push("(deny file-write*)");
  const canonical = [...new Set(writable.map(canonicalPath))];
  const allows = ["(literal \"/dev/null\")", ...canonical.map((dir) => `(subpath "${escapeSchemeString(dir)}")`)];
  lines.push("(allow file-write*");
  for (const allow of allows) lines.push(`  ${allow}`);
  lines.push(")");
  return lines.join("\n");
}

/** Wrap a shell command with sandbox-exec; the cwd is writable, the rest is not. */
export function wrapShellCommand(
  command: string,
  options: { cwd: string; allowNetwork: boolean; home?: string },
): { file: string; args: string[] } {
  const profile = buildSandboxProfile({
    cwd: options.cwd,
    allowNetwork: options.allowNetwork,
    ...(options.home !== undefined ? { home: options.home } : {}),
  });
  return {
    file: SANDBOX_EXEC,
    args: ["-p", profile, "/bin/sh", "-c", command],
  };
}