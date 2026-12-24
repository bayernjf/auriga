import { realpathSync } from "node:fs";
import { resolve, relative, isAbsolute, basename, sep, dirname, join } from "node:path";

/**
 * Path safety for the builtin file tools.
 *
 * Two independent rules:
 * 1. M1: a path must stay inside the working directory. Anything that resolves
 *    outside it (`..`, an absolute path) is refused.
 * 2. Credential carriers: a path inside the cwd can still be a secrets carrier —
 *    `.env`, `.git/config` (remote URLs with tokens), `.ssh`-style key
 *    directories, `id_rsa`, `*.pem`. The archived original's `fs-guard.ts`
 *    refused these for the same reason ("must never reach the server's own
 *    secrets"), but it did so by rejecting *every* dotfile segment, which would
 *    also block `.gitignore` and `.github/`. This refuses the carrier itself and
 *    leaves ordinary dotfiles readable — narrower, and no less safe for the
 *    files that actually hold credentials.
 *
 * Why refuse instead of redact: a tool that silently blanks a `.env` leaves
 * the caller convinced it read the file. Refusing says so plainly.
 */

/** Directory segments that hold credentials, matched at any depth. */
const CREDENTIAL_DIR = new Set([".git", ".ssh", ".aws", ".gnupg", ".docker", ".kube"]);

/** File names that are credentials outright. */
const CREDENTIAL_FILE = new Set([
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".jwt-secret",
  ".encryption-keys",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials",
  "credentials.json",
]);

/** `.env`, `.env.local`, `.env.production`… — every dotenv variant. */
const DOTENV = /^\.env(\..*)?$/i;

/** Key and certificate material by extension. */
const CREDENTIAL_EXT = /\.(pem|key|p12|pfx|jks|keystore)$/i;

/**
 * Why `abs` must not be read or written, or null when it is fine. Exported so
 * a tool can report an accurate reason instead of "outside cwd".
 */
export function credentialPathReason(abs: string): string | null {
  for (const segment of abs.split(sep)) {
    if (CREDENTIAL_DIR.has(segment)) return `refusing a credential directory: ${segment}`;
  }
  const name = basename(abs);
  if (DOTENV.test(name)) return "refusing a dotenv file";
  if (CREDENTIAL_FILE.has(name)) return `refusing a credential file: ${name}`;
  if (CREDENTIAL_EXT.test(name)) return `refusing key material: ${name}`;
  return null;
}

function isOutside(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel === ".." || rel.startsWith("../") || isAbsolute(rel);
}

/**
 * Resolve symlinks along the deepest existing prefix of `abs` and append the
 * part that does not exist yet. A path that does not exist is checked through
 * its nearest existing ancestor, so mkdir + write cannot walk out via a link.
 */
function realTargetOf(abs: string): string | null {
  let current = abs;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length > 0 ? join(real, ...tail.reverse()) : real;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return null;
      const parent = dirname(current);
      if (parent === current) return null;
      tail.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Resolve an input path against the working directory and fail closed when it
 * escapes the cwd or lands on a credential carrier.
 *
 * The lexical check alone is not enough: a symlink inside the cwd can point
 * outside it. The real path is therefore checked against the real cwd too.
 */
export function resolveWithinCwd(cwd: string, input: string): string | null {
  const abs = resolve(cwd, input);
  if (isOutside(cwd, abs)) return null;
  if (credentialPathReason(abs) !== null) return null;
  let realCwd: string;
  try {
    realCwd = realpathSync(cwd);
  } catch {
    // The cwd may not exist yet (tests use synthetic paths): resolve its
    // existing prefix the same way as the target so /tmp and /private/tmp agree.
    realCwd = realTargetOf(resolve(cwd)) ?? resolve(cwd);
  }
  const realAbs = realTargetOf(abs);
  if (realAbs === null) return null;
  if (isOutside(realCwd, realAbs)) return null;
  if (credentialPathReason(realAbs) !== null) return null;
  return abs;
}
