import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Build the CLI once, before any worker starts. Several test files spawn the
 * built entry, and building from each of them let one worker rewrite `dist/`
 * while another was executing it — a rare, unreproducible failure that looked
 * like a permission-alias bug.
 */
export default function setup(): void {
  const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], { cwd: repoRoot, stdio: "inherit" });
}
