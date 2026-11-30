import { resolve, relative, isAbsolute } from "node:path";

/**
 * Resolve an input path against the working directory and fail closed when it
 * escapes the cwd (M1 path-safety rule for builtin file tools).
 */
export function resolveWithinCwd(cwd: string, input: string): string | null {
  const abs = resolve(cwd, input);
  const rel = relative(cwd, abs);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    return null;
  }
  return abs;
}
