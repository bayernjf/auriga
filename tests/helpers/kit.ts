import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { resetKitPool } from "../../src/model/kit.js";

/**
 * Shared isolation for tests that build a `ModelKitAdapter`.
 *
 * The kit pulls its catalog once per hub+cache and pools the instance, so a
 * test that reused a cache path would silently inherit another test's catalog.
 * Each call hands out a fresh path; the cleanup registered here also stops the
 * pooled kit's refresh timer so it cannot outlive the file.
 */
const dirs: string[] = [];

export function freshCachePath(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-kit-"));
  dirs.push(dir);
  return join(dir, "hub-catalog.json");
}

afterEach(() => {
  resetKitPool();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
