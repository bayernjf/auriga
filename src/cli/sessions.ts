import { readFileSync } from "node:fs";
import type { CliArgs } from "./args.js";
import { SessionStore } from "../host/session/store.js";
import { verifyLogChain } from "../log/hash-chain.js";
import type { ChainVerification } from "../log/hash-chain.js";
import { resolveSessionTarget } from "./session-target.js";

const USAGE = "Usage: auriga sessions verify [<session-id | \"last\" | path>] [--json]\n";

export interface VerifiedSessionFile {
  path: string;
  /** Present unless the file could not be read. */
  verification?: ChainVerification;
  error?: string;
}

/**
 * `auriga sessions verify [target]`: recompute the hash chain of one session
 * (or of every stored session) and report where it breaks — a corrupt line, an
 * edited event, a removed or reordered line, or a line written without a hash
 * inside a chain. Exits 1 when any file fails verification.
 */
export async function runSessionsCommand(args: CliArgs): Promise<void> {
  const words = args.goal.trim().split(/\s+/).filter(Boolean);
  if (words[0] !== "verify" || words.length > 2) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const cwd = args.cwd ?? process.cwd();
  let targets: string[];
  try {
    if (words[1] !== undefined) {
      targets = [resolveSessionTarget(words[1], { cwd }).path];
    } else {
      targets = new SessionStore({ cwd }).files().map((f) => f.path);
    }
  } catch (err) {
    process.stderr.write(`sessions: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }

  const results: VerifiedSessionFile[] = targets.map((path) => {
    try {
      return { path, verification: verifyLogChain(readFileSync(path, "utf8")) };
    } catch (err) {
      return { path, error: err instanceof Error ? err.message : String(err) };
    }
  });
  const failed = results.filter((r) => r.error !== undefined || !r.verification?.ok).length;
  const ok = results.length - failed;

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: failed === 0,
          files: results.map((r) =>
            r.verification ? { path: r.path, ...r.verification } : { path: r.path, ok: false, error: r.error },
          ),
        },
        null,
        2,
      )}\n`,
    );
  } else if (results.length === 0) {
    process.stdout.write("no sessions to verify\n");
  } else {
    const out: string[] = [];
    for (const r of results) {
      if (r.error !== undefined) {
        out.push(`✗ ${r.path}: cannot read: ${r.error}`);
        continue;
      }
      const v = r.verification!;
      if (!v.ok) {
        out.push(`✗ ${r.path}: ${v.issues.length} issue(s) in ${v.lines} line(s)`);
        for (const issue of v.issues) out.push(`    line ${issue.line}: ${issue.kind}: ${issue.detail}`);
      } else if (v.chained === 0) {
        out.push(`- ${r.path}: ${v.lines} line(s), no hash chain (written before hash chains existed)`);
      } else {
        out.push(
          `✓ ${r.path}: ${v.chained} line(s) chained${v.unchained ? `, ${v.unchained} legacy prefix line(s)` : ""}, head ${v.headHash!.slice(0, 16)}`,
        );
      }
    }
    out.push(`verified ${results.length} file(s): ${ok} ok, ${failed} failed`);
    process.stdout.write(`${out.join("\n")}\n`);
  }
  if (failed > 0) process.exitCode = 1;
}