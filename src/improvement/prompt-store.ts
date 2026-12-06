import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SYSTEM_PROMPT } from "../session.js";
import { VersionedPrompt, type PromptVersion } from "./versioned-prompt.js";

/**
 * Durable versioned prompt (ADR-0008 gate: "rollback executable"). The
 * in-memory VersionedPrompt is the authority while a process runs; this store
 * makes its full history survive across CLI invocations so an approved
 * improvement is reusable and a rejected one never mutates the file.
 */

export interface PromptFile {
  versions: PromptVersion[];
}

/** Load the versioned prompt from disk, seeding the baseline when absent. */
export function loadPromptFile(path: string): VersionedPrompt {
  if (!existsSync(path)) return new VersionedPrompt(SYSTEM_PROMPT);
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`invalid prompt file at ${path}: not valid JSON`);
  }
  const versions = (parsed as PromptFile | null)?.versions;
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error(`invalid prompt file at ${path}: versions must be a non-empty array`);
  }
  return VersionedPrompt.restore(versions as PromptVersion[]);
}

/** Persist the full prompt history (atomic enough for a single process). */
export function savePromptFile(path: string, prompt: VersionedPrompt): void {
  const dir = dirname(path);
  if (dir !== "." && dir !== "") mkdirSync(dir, { recursive: true });
  const data: PromptFile = { versions: prompt.history() };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

/**
 * Write one prompt variant as a file a child process can load with
 * `--prompt-file`: the variant *is* the whole system prompt of that side, in
 * the same versioned shape `loadPromptFile` reads. The A/B of `--improve` hands
 * each side its own variant this way, because a child process cannot be handed
 * a prompt in memory.
 */
export function writePromptVariant(path: string, systemPrompt: string): string {
  const dir = dirname(path);
  if (dir !== "." && dir !== "") mkdirSync(dir, { recursive: true });
  const versions: PromptVersion[] = [{ version: 1, prompt: systemPrompt, appliedAt: new Date().toISOString() }];
  const data: PromptFile = { versions };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
  return path;
}
