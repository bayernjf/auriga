import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { VersionedPipeline, type PipelineVersion } from "./versioned-pipeline.js";

/** Durable versioned pipeline selection (module paths, not pipeline code). */
export interface PipelineFile {
  versions: PipelineVersion[];
}

/** Load the versioned pipeline selection; a missing file starts with the built-in flow. */
export function loadPipelineFile(path: string): VersionedPipeline {
  if (!existsSync(path)) return new VersionedPipeline();
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`invalid pipeline file at ${path}: not valid JSON`);
  }
  const versions = (parsed as PipelineFile | null)?.versions;
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error(`invalid pipeline file at ${path}: versions must be a non-empty array`);
  }
  return VersionedPipeline.restore(versions as PipelineVersion[]);
}

/** Persist the full pipeline selection history (atomic enough for one process). */
export function savePipelineFile(path: string, pipeline: VersionedPipeline): void {
  const dir = dirname(path);
  if (dir !== "." && dir !== "") mkdirSync(dir, { recursive: true });
  const data: PipelineFile = { versions: pipeline.history() };
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}
