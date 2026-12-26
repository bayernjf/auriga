import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ImprovementPipeline } from "./pipeline.js";

/** A user-supplied pipeline module that cannot be imported or does not match the contract. */
export class PipelineLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PipelineLoadError";
  }
}

function isPipeline(value: unknown): value is ImprovementPipeline {
  return typeof value === "object" && value !== null && typeof (value as { run?: unknown }).run === "function";
}

/**
 * Dynamically load a custom improvement pipeline from a JS module.
 *
 * Accepted shapes (in order): a default export that is a pipeline object
 * (`{ run(input) }`), an async factory returning one, a named `pipeline`
 * export, or a named `createPipeline` factory. The module path is resolved
 * against `cwd`; a missing file, import failure, or invalid shape is a
 * `PipelineLoadError` so the CLI can exit 2 before spending any model budget.
 */
export async function loadImprovementPipeline(
  modulePath: string,
  cwd: string = process.cwd(),
): Promise<ImprovementPipeline> {
  const absolute = isAbsolute(modulePath) ? modulePath : resolve(cwd, modulePath);
  let stat;
  try {
    stat = statSync(absolute);
  } catch {
    throw new PipelineLoadError(`pipeline module not found: ${modulePath}`);
  }
  if (!stat.isFile()) {
    throw new PipelineLoadError(`pipeline module is not a file: ${modulePath}`);
  }

  let mod: Record<string, unknown>;
  try {
    mod = (await import(pathToFileURL(absolute).href)) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new PipelineLoadError(`cannot import pipeline ${modulePath}: ${message}`);
  }

  let candidate: unknown = mod.default ?? mod.pipeline ?? mod.createPipeline;
  if (candidate === undefined) {
    throw new PipelineLoadError(
      `pipeline module ${modulePath} must export a pipeline object with run(input) (default export, "pipeline" or "createPipeline")`,
    );
  }
  if (typeof candidate === "function") {
    try {
      candidate = await (candidate as () => unknown)();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new PipelineLoadError(`pipeline factory in ${modulePath} failed: ${message}`);
    }
  }
  if (!isPipeline(candidate)) {
    throw new PipelineLoadError(
      `pipeline module ${modulePath} must export a pipeline object with run(input) (default export, "pipeline" or "createPipeline")`,
    );
  }
  return candidate;
}