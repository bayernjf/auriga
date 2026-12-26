import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * Link dependency directories from a repo into an eval worktree.
 *
 * `node_modules` is materialised as a directory of per-entry symlinks instead
 * of one directory symlink so historical worktrees can get compatibility
 * aliases without mutating the real repo's node_modules. Older commits
 * (through 0.4.x) imported `@model-hub/model-kit`; the package now ships as
 * `@bayjf/model-kit`. Linking the old specifier to the installed new package
 * keeps those worktrees buildable in CI with no sibling repo.
 */
export function linkWorkspaceDirs(repoPath: string, workspace: string, dirs: string[] = ["node_modules"]): void {
  for (const dir of dirs) {
    const src = join(repoPath, dir);
    if (!existsSync(src)) continue;
    const dest = join(workspace, dir);
    if (dir === "node_modules" && statSync(src).isDirectory()) {
      linkNodeModules(src, dest);
    } else {
      symlinkSync(src, dest, "dir");
    }
  }
}

function linkNodeModules(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    // The legacy scope is rebuilt below as a real directory; symlinking an
    // empty repo directory here would write the alias into the repo instead.
    if (entry.name === "@model-hub") continue;
    const target = join(src, entry.name);
    const link = join(dest, entry.name);
    const type = entry.isDirectory() ? "dir" : "file";
    try {
      symlinkSync(target, link, type);
    } catch {
      // A concurrent case or pre-existing entry is harmless; keep linking.
    }
  }
  const legacy = join(dest, "@model-hub", "model-kit");
  const current = join(dest, "@bayjf", "model-kit");
  if (existsSync(current)) {
    mkdirSync(join(dest, "@model-hub"), { recursive: true });
    symlinkSync(current, legacy, "dir");
  }
}
