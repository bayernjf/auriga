import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Opt-in workspace sandbox for `run_shell` (design 16 §4, design 17 §6).
 *
 * `sandbox-exec` wraps the shell in an SBPL profile: files outside the
 * workspace stay non-writable, and network is denied unless explicitly
 * allowed. With `isolateReads`, all host reads are denied by default; only the
 * workspace, synthetic HOME, Node runtime, system runtime dirs and explicit
 * readableDirs are admitted. Opt-in because `npm install` and `git fetch`
 * would otherwise fail with a surprise; unsupported platforms fail closed
 * instead of silently running without isolation.
 */

export interface SandboxOptions {
  mode: "workspace";
  allowNetwork: boolean;
  /** Deny host reads except workspace, synthetic HOME, runtime/system dirs (used by eval runs). */
  isolateReads?: boolean;
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export function sandboxAvailable(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" && existsSync(SANDBOX_EXEC);
}

/** A workspace sandbox request must never silently become an unsandboxed run. */
export function sandboxUnavailableError(platform: NodeJS.Platform = process.platform): string | undefined {
  if (sandboxAvailable(platform)) return undefined;
  if (platform !== "darwin") {
    return `workspace sandbox is not supported on ${platform}; use --sandbox off to explicitly run without isolation`;
  }
  return `workspace sandbox is unavailable: ${SANDBOX_EXEC} was not found; use --sandbox off to explicitly run without isolation`;
}

/** Escape a string literal for an SBPL filter. */
export function escapeSchemeString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export interface SandboxProfileOptions {
  cwd: string;
  allowNetwork: boolean;
  /** When network is denied, still allow localhost bind/inbound/outbound (local test servers). */
  allowLoopbackNetwork?: boolean;
  home?: string;
  /** Extra writable directories (defaults: /tmp, /private/tmp, <home>/.auriga, os.tmpdir()). */
  writableDirs?: string[];
  /** Deny all host reads except workspace, synthetic HOME, runtime/system dirs and readableDirs. */
  isolateReads?: boolean;
  /** Extra readable directories when isolateReads is on. */
  readableDirs?: string[];
  /** Synthetic HOME directory for read-isolated commands (created by the backend). */
  sandboxHome?: string;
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

/** Read-only paths needed to run node/npm from a custom runtime (e.g. nvm/homebrew). */
function runtimeReadableDirs(): string[] {
  const node = canonicalPath(process.execPath);
  const bin = dirname(node);
  const root = dirname(bin);
  const dirs = [node, bin];
  if (existsSync(join(root, "lib", "node_modules")) || existsSync(join(root, "node_modules"))) dirs.push(root);
  return dirs;
}

export function buildSandboxProfile(options: SandboxProfileOptions): string {
  const home = options.home ?? homedir();
  const isolateReads = options.isolateReads === true;
  const writableDefaults = isolateReads
    ? [options.cwd, ...(options.sandboxHome !== undefined ? [options.sandboxHome] : [])]
    : [
        options.cwd,
        "/private/tmp",
        "/tmp",
        join(home, ".auriga"),
        ...(options.sandboxHome !== undefined ? [options.sandboxHome] : []),
      ];
  const writable = options.writableDirs ?? writableDefaults;
  const lines: string[] = ["(version 1)", "(allow default)"];
  if (!options.allowNetwork) {
    lines.push("(deny network*)");
    if (options.allowLoopbackNetwork === true) {
      // Keep external network denied while letting hidden tests start local
      // HTTP servers and talk to 127.0.0.1 / localhost.
      lines.push('(allow network-bind (local ip "localhost:*"))');
      lines.push('(allow network-inbound (local ip "localhost:*"))');
      lines.push('(allow network-outbound (remote ip "localhost:*"))');
    }
  }
  lines.push("(deny file-write*)");
  const canonical = [...new Set(writable.map(canonicalPath))];
  const allows = ["(literal \"/dev/null\")", ...canonical.map((dir) => `(subpath "${escapeSchemeString(dir)}")`)];
  lines.push("(allow file-write*");
  for (const allow of allows) lines.push(`  ${allow}`);
  lines.push(")");
  if (isolateReads) {
    // Isolated shells get a default-deny read profile: only the workspace,
    // synthetic HOME, Node runtime, system runtime dirs and explicit
    // readableDirs are admitted, so host home, /tmp siblings, /Volumes and
    // other absolute host paths stay unreadable.
    const systemReadable = ["/System", "/usr", "/bin", "/sbin", "/Library", "/private/etc", "/dev", "/private/var/db"];
    for (const optional of ["/Applications/Xcode.app", "/opt/homebrew", "/usr/local"]) {
      if (existsSync(optional)) systemReadable.push(optional);
    }
    const readable = [
      ...systemReadable.map(canonicalPath),
      options.cwd,
      ...(options.sandboxHome !== undefined ? [options.sandboxHome] : []),
      ...runtimeReadableDirs(),
      ...(options.readableDirs ?? []),
    ]
      .map(canonicalPath)
      .filter((dir, index, all) => all.indexOf(dir) === index);
    // The global deny comes first and the narrow allow list follows: in SBPL
    // the last matching rule wins. `(literal "/")` keeps path traversal and
    // process startup working without granting directory contents.
    lines.push("(deny file-read-data)");
    lines.push("(allow file-read-data");
    lines.push('  (literal "/")');
    for (const dir of readable) lines.push(`  (subpath "${escapeSchemeString(dir)}")`);
    lines.push(")");
  }
  return lines.join("\n");
}

/** Wrap a shell command with sandbox-exec; the cwd is writable, the rest is not. */
export function wrapShellCommand(
  command: string,
  options: {
    cwd: string;
    allowNetwork: boolean;
    allowLoopbackNetwork?: boolean;
    home?: string;
    isolateReads?: boolean;
    sandboxHome?: string;
    readableDirs?: string[];
  },
): { file: string; args: string[] } {
  const profile = buildSandboxProfile({
    cwd: options.cwd,
    allowNetwork: options.allowNetwork,
    ...(options.allowLoopbackNetwork === true ? { allowLoopbackNetwork: true } : {}),
    ...(options.home !== undefined ? { home: options.home } : {}),
    ...(options.isolateReads === true ? { isolateReads: true } : {}),
    ...(options.sandboxHome !== undefined ? { sandboxHome: options.sandboxHome } : {}),
    ...(options.readableDirs !== undefined ? { readableDirs: options.readableDirs } : {}),
  });
  return {
    file: SANDBOX_EXEC,
    args: ["-p", profile, "/bin/sh", "-c", command],
  };
}
