import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

/**
 * Opt-in workspace sandbox for `run_shell` (design 16 §4, design 17 §6).
 *
 * On macOS `sandbox-exec` wraps the shell in an SBPL profile; on Linux
 * `bubblewrap` (bwrap) builds a mount/network namespace with the workspace
 * bind-mounted read-write. Files outside the workspace stay non-writable, and
 * network is denied unless explicitly allowed. With `isolateReads`, all host
 * reads are denied by default; only the workspace, synthetic HOME, Node
 * runtime, system runtime dirs and explicit readableDirs are admitted. Opt-in
 * because `npm install` and `git fetch` would otherwise fail with a surprise;
 * unsupported platforms fail closed instead of silently running without
 * isolation.
 */

export interface SandboxOptions {
  mode: "workspace";
  allowNetwork: boolean;
  /** Keep external network denied but allow localhost bind/inbound/outbound (local test servers). */
  allowLoopbackNetwork?: boolean;
  /** Deny host reads except workspace, synthetic HOME, runtime/system dirs (used by eval runs). */
  isolateReads?: boolean;
}

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Locate the bubblewrap binary (common paths first, then PATH). */
export function findBwrapPath(envPath: string | undefined = process.env.PATH): string | undefined {
  for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]) {
    if (existsSync(candidate)) return candidate;
  }
  if (!envPath) return undefined;
  for (const dir of envPath.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "bwrap");
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function sandboxAvailable(platform: NodeJS.Platform = process.platform, bwrapPath?: string | null): boolean {
  if (platform === "darwin") return existsSync(SANDBOX_EXEC);
  if (platform === "linux") {
    const candidate = bwrapPath === null ? undefined : (bwrapPath ?? findBwrapPath());
    return candidate !== undefined && candidate !== "" && existsSync(candidate);
  }
  return false;
}

/** Platform-specific message for a host without a workspace sandbox wrapper. */
export function sandboxUnavailableReason(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") {
    return `workspace sandbox is unavailable: ${SANDBOX_EXEC} was not found; use --sandbox off to explicitly run without isolation`;
  }
  if (platform === "linux") {
    return "workspace sandbox is unavailable: bubblewrap (bwrap) was not found; install bubblewrap or use --sandbox off to explicitly run without isolation";
  }
  return `workspace sandbox is not supported on ${platform}; use --sandbox off to explicitly run without isolation`;
}

/** A workspace sandbox request must never silently become an unsandboxed run. */
export function sandboxUnavailableError(
  platform: NodeJS.Platform = process.platform,
  bwrapPath?: string | null,
): string | undefined {
  if (sandboxAvailable(platform, bwrapPath)) return undefined;
  return sandboxUnavailableReason(platform);
}

/** Structured view of the host's workspace sandbox, shared by `doctor` and eval fallback reporting. */
export interface SandboxBackendInfo {
  platform: NodeJS.Platform;
  /** The wrapper the platform would use, or `unsupported` when none applies. */
  wrapper: "sandbox-exec" | "bubblewrap" | "unsupported";
  available: boolean;
  /** Absolute wrapper path when available. */
  wrapperPath?: string;
  /** Whether the available wrapper can enforce host read isolation. */
  readIsolationSupported: boolean;
  /** Human-readable reason when unavailable; undefined when available. */
  reason?: string;
}

export function sandboxBackendInfo(
  platform: NodeJS.Platform = process.platform,
  bwrapPath?: string | null,
): SandboxBackendInfo {
  const available = sandboxAvailable(platform, bwrapPath);
  const wrapper: SandboxBackendInfo["wrapper"] =
    platform === "darwin" ? "sandbox-exec" : platform === "linux" ? "bubblewrap" : "unsupported";
  if (available) {
    const wrapperPath =
      platform === "darwin" ? SANDBOX_EXEC : bwrapPath === null ? undefined : (bwrapPath ?? findBwrapPath());
    return {
      platform,
      wrapper: wrapper as "sandbox-exec" | "bubblewrap",
      available: true,
      ...(wrapperPath !== undefined ? { wrapperPath } : {}),
      readIsolationSupported: true,
    };
  }
  return {
    platform,
    wrapper,
    available: false,
    readIsolationSupported: false,
    reason: sandboxUnavailableError(platform, bwrapPath) ?? "workspace sandbox is unavailable",
  };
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

function pathWithin(path: string, parent: string): boolean {
  const normalizedParent = parent.endsWith("/") ? parent : `${parent}/`;
  return path === parent || path.startsWith(normalizedParent);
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

export interface ShellSandboxOptions {
  cwd: string;
  allowNetwork: boolean;
  allowLoopbackNetwork?: boolean;
  home?: string;
  isolateReads?: boolean;
  sandboxHome?: string;
  readableDirs?: string[];
  writableDirs?: string[];
}

/**
 * Linux bubblewrap invocation. In default workspace mode the host root is
 * mounted read-only and only the workspace/temp dirs are bind-mounted
 * writable. With `isolateReads`, the root is an empty tmpfs and only runtime
 * dirs, `/etc`, `/proc`, `/dev`, the workspace, synthetic HOME and explicit
 * readableDirs are bind-mounted; the rest of the host filesystem simply does
 * not exist in the namespace.
 */
export function buildBubblewrapCommand(
  command: string,
  options: ShellSandboxOptions & { bwrapPath?: string },
): { file: string; args: string[] } {
  const file = options.bwrapPath ?? findBwrapPath();
  if (!file || !existsSync(file)) {
    throw new Error(sandboxUnavailableError("linux", options.bwrapPath ?? null) ?? "bubblewrap is unavailable");
  }
  const home = options.home ?? homedir();
  const isolateReads = options.isolateReads === true;
  const args: string[] = ["--die-with-parent", "--new-session", "--unshare-all"];
  if (options.allowNetwork) {
    // Cancel only the network namespace from --unshare-all; other namespaces
    // stay isolated.
    args.push("--share-net");
  }
  const privateTmpDirs: string[] = [];
  if (isolateReads) {
    for (const dir of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/lib32", "/etc"]) {
      args.push("--ro-bind-try", dir, dir);
    }
  } else {
    args.push("--ro-bind", "/", "/");
    // Host /tmp is shared by test/eval workspaces on Linux. Mount a private
    // tmpfs there instead of bind-mounting host /tmp writable, otherwise a
    // shell whose workspace lives under /tmp could write (or delete) sibling
    // temp dirs outside its workspace.
    privateTmpDirs.push("/tmp");
    if (existsSync("/var/tmp")) privateTmpDirs.push("/var/tmp");
  }
  args.push("--dev", "/dev", "--proc", "/proc");
  for (const dir of privateTmpDirs) args.push("--tmpfs", dir);

  const mountedReadOnly: string[] = [];
  const mountReadOnly = (dir: string): void => {
    // Bind at the caller's absolute path (not realpath) so a workspace or
    // readable dir reached through a symlinked directory stays reachable by
    // the same path inside the namespace.
    const target = resolve(dir);
    if (!existsSync(target)) return;
    if (mountedReadOnly.some((existing) => pathWithin(target, existing))) return;
    mountedReadOnly.push(target);
    args.push("--ro-bind-try", target, target);
  };

  if (isolateReads) {
    const systemBound = ["/usr", "/etc", "/bin", "/sbin", "/lib", "/lib64", "/lib32"];
    for (const dir of runtimeReadableDirs()) {
      if (!systemBound.some((prefix) => pathWithin(dir, prefix))) mountReadOnly(dir);
    }
    for (const dir of options.readableDirs ?? []) {
      if (pathWithin(dir, options.cwd)) continue;
      mountReadOnly(dir);
    }
  }

  const writableDefaults = isolateReads
    ? [options.cwd, ...(options.sandboxHome !== undefined ? [options.sandboxHome] : [])]
    : [
        options.cwd,
        join(home, ".auriga"),
        ...(options.sandboxHome !== undefined ? [options.sandboxHome] : []),
      ];
  const writable = [...new Set((options.writableDirs ?? writableDefaults).map((dir) => resolve(dir)))];
  for (const dir of writable) {
    if (!existsSync(dir)) continue;
    args.push("--bind", dir, dir);
  }

  const loopbackPrelude =
    "if command -v ip >/dev/null 2>&1; then ip link set lo up >/dev/null 2>&1 || true; elif command -v ifconfig >/dev/null 2>&1; then ifconfig lo up >/dev/null 2>&1 || true; fi";
  const script =
    options.allowLoopbackNetwork === true && !options.allowNetwork ? `${loopbackPrelude}\n${command}` : command;
  args.push("--", "/bin/sh", "-c", script);
  return { file, args };
}

/** Wrap a shell command with the platform sandbox; the cwd is writable, the rest is not. */
export function wrapShellCommand(
  command: string,
  options: ShellSandboxOptions & { platform?: NodeJS.Platform; bwrapPath?: string },
): { file: string; args: string[] } {
  const platform = options.platform ?? process.platform;
  if (platform === "linux") {
    return buildBubblewrapCommand(command, options);
  }
  if (platform !== "darwin") {
    throw new Error(sandboxUnavailableError(platform, options.bwrapPath));
  }
  const profile = buildSandboxProfile({
    cwd: options.cwd,
    allowNetwork: options.allowNetwork,
    ...(options.allowLoopbackNetwork === true ? { allowLoopbackNetwork: true } : {}),
    ...(options.home !== undefined ? { home: options.home } : {}),
    ...(options.isolateReads === true ? { isolateReads: true } : {}),
    ...(options.sandboxHome !== undefined ? { sandboxHome: options.sandboxHome } : {}),
    ...(options.readableDirs !== undefined ? { readableDirs: options.readableDirs } : {}),
    ...(options.writableDirs !== undefined ? { writableDirs: options.writableDirs } : {}),
  });
  return {
    file: SANDBOX_EXEC,
    args: ["-p", profile, "/bin/sh", "-c", command],
  };
}