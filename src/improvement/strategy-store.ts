import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { strategyFromJson } from "./strategy.js";
import { VersionedStrategy, type StrategyVersion } from "./versioned-strategy.js";

/**
 * Durable versioned strategy (ADR-0008 gate: "rollback executable"). The
 * in-memory VersionedStrategy is the authority while a process runs; this store
 * makes its full history survive across CLI invocations. A legacy single-
 * strategy file ({name, directives}) still loads by wrapping it as version 1.
 */

export interface StrategyFile {
  versions: StrategyVersion[];
}

/** Load the versioned strategy from disk; legacy single-strategy files wrap as v1. */
export function loadStrategyFile(path: string): VersionedStrategy {
  if (!existsSync(path)) {
    throw new Error(`strategy file not found: ${path}`);
  }
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`invalid strategy file at ${path}: not valid JSON`);
  }

  const versions = (parsed as StrategyFile | null)?.versions;
  if (Array.isArray(versions)) {
    if (versions.length === 0) {
      throw new Error(`invalid strategy file at ${path}: versions must be a non-empty array`);
    }
    return VersionedStrategy.restore(versions as StrategyVersion[]);
  }

  // Legacy single-strategy format: { name, directives }.
  return new VersionedStrategy(strategyFromJson(raw));
}

/** Persist the full strategy history (atomic enough for a single process). */
export function saveStrategyFile(path: string, strategy: VersionedStrategy): void {
  const dir = dirname(path);
  if (dir !== "." && dir !== "") mkdirSync(dir, { recursive: true });
  const data: StrategyFile = { versions: strategy.history() };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}
