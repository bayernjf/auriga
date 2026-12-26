import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Materialise dependency directories from a repo into an eval workspace.
 *
 * Earlier versions symlinked node_modules entries back to the host repo. That
 * leaked the host repository's absolute path through `readlink` and allowed an
 * agent editing dependency files to mutate the host checkout. Copying gives
 * each workspace an independent dependency tree with no symlink to the host.
 *
 * Historical commits (through 0.4.x) imported `@model-hub/model-kit`; the
 * package now ships as `@bayjf/model-kit`. A real copy is placed under the
 * legacy specifier so those workspaces stay buildable without a sibling repo.
 */
export function materializeWorkspaceDirs(repoPath: string, workspace: string, dirs: string[] = ["node_modules"]): void {
  for (const dir of dirs) {
    const src = join(repoPath, dir);
    if (!existsSync(src)) continue;
    const dest = join(workspace, dir);
    rmSync(dest, { recursive: true, force: true });
    cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
    if (dir === "node_modules" && statSync(src).isDirectory()) {
      addLegacyModelKitAlias(dest);
    }
  }
}

function addLegacyModelKitAlias(nodeModules: string): void {
  const legacyScope = join(nodeModules, "@model-hub");
  const current = join(nodeModules, "@bayjf", "model-kit");
  if (!existsSync(current)) return;
  // The legacy scope is rebuilt below as a real directory; the copied empty
  // repo scope must not be reused.
  rmSync(legacyScope, { recursive: true, force: true });
  mkdirSync(legacyScope, { recursive: true });
  cpSync(current, join(legacyScope, "model-kit"), { recursive: true, verbatimSymlinks: true });
}
