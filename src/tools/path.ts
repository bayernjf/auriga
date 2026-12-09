import { resolve, relative, isAbsolute, basename, sep } from "node:path";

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

/**
 * Resolve an input path against the working directory and fail closed when it
 * escapes the cwd or lands on a credential carrier.
 */
export function resolveWithinCwd(cwd: string, input: string): string | null {
  const abs = resolve(cwd, input);
  const rel = relative(cwd, abs);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    return null;
  }
  if (credentialPathReason(abs) !== null) return null;
  return abs;
}
