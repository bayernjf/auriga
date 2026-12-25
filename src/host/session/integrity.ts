import { readFileSync } from "node:fs";
import { verifyLogChain, type ChainVerification } from "../../log/hash-chain.js";

/**
 * Shared session log integrity check (AU-87 + AU-89). `sessions verify`,
 * `sessions fork` and `sessions tree` all go through this function so a log
 * that one command considers trustworthy is trusted the same way by the rest.
 */
export interface SessionIntegrityResult {
  path: string;
  /** Present unless the file could not be read. */
  verification?: ChainVerification;
  error?: string;
}

export function verifySessionFile(path: string): SessionIntegrityResult {
  try {
    return { path, verification: verifyLogChain(readFileSync(path, "utf8")) };
  } catch (err) {
    return { path, error: err instanceof Error ? err.message : String(err) };
  }
}
