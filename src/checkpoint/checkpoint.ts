import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep, isAbsolute } from "node:path";
import type { Plan } from "../plan/plan.js";

export interface CheckpointFile {
  path: string;
  sha256: string;
  size: number;
  mode: number;
}

export interface CheckpointManifest {
  version: 1;
  id: string;
  createdAt: string;
  cwd: string;
  files: CheckpointFile[];
  skipped: Array<{ path: string; reason: string }>;
  plan?: Plan;
}

export interface CheckpointDiff {
  added: string[];
  modified: string[];
  deleted: string[];
}

export interface RestoreResult {
  id: string;
  destination: string;
  files: number;
  plan?: Plan;
}

const IGNORED = new Set([
  ".git", ".auriga", "node_modules", "dist", "build", "coverage", ".next",
  ".nuxt", "target", "vendor", ".venv", "venv", "__pycache__", ".cache",
]);
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const IGNORED_FILES = new Set([".npmrc", ".netrc", "id_rsa", "id_ed25519"]);

function safeRelative(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && !path.includes("\\") && !path.split("/").includes("..");
}

/** Resolve symlinks in the nearest existing ancestor, even for a new output directory. */
async function canonicalPath(path: string): Promise<string> {
  const target = resolve(path);
  let current = target;
  while (true) {
    try {
      const real = await realpath(current);
      return resolve(real, relative(current, target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

async function hashFile(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function scanWorkspace(cwd: string): Promise<{ files: CheckpointFile[]; skipped: CheckpointManifest["skipped"] }> {
  const root = resolve(cwd);
  const files: CheckpointFile[] = [];
  const skipped: CheckpointManifest["skipped"] = [];
  const visit = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      skipped.push({ path: relative(root, directory), reason: (error as Error).message });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const path = relative(root, absolute).split(sep).join("/");
      if (entry.isSymbolicLink()) {
        skipped.push({ path, reason: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        if (IGNORED.has(entry.name) || entry.name.startsWith(".")) continue;
        await visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      if (IGNORED_FILES.has(entry.name) || entry.name.startsWith(".env") || entry.name.endsWith(".pem") || entry.name.endsWith(".key")) {
        skipped.push({ path, reason: "potential credential file" });
        continue;
      }
      try {
        const info = await lstat(absolute);
        if (info.size > MAX_FILE_BYTES) {
          skipped.push({ path, reason: `larger than ${MAX_FILE_BYTES} bytes` });
          continue;
        }
        files.push({ path, sha256: await hashFile(absolute), size: info.size, mode: info.mode & 0o777 });
      } catch (error) {
        skipped.push({ path, reason: (error as Error).message });
      }
    }
  };
  await visit(root);
  return { files, skipped };
}

export class CheckpointStore {
  readonly root: string;
  constructor(readonly cwd: string) {
    this.root = join(cwd, ".auriga", "checkpoints");
  }
  path(id: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`invalid checkpoint id: ${id}`);
    return join(this.root, id);
  }
  async create(plan?: Plan): Promise<CheckpointManifest> {
    const id = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const directory = this.path(id);
    const { files, skipped } = await scanWorkspace(this.cwd);
    await mkdir(join(directory, "files"), { recursive: true });
    for (const file of files) {
      const source = join(this.cwd, file.path);
      const destination = join(directory, "files", file.path);
      await mkdir(join(destination, ".."), { recursive: true });
      await copyFile(source, destination);
    }
    const manifest: CheckpointManifest = {
      version: 1,
      id,
      createdAt: new Date().toISOString(),
      cwd: resolve(this.cwd),
      files,
      skipped,
      ...(plan ? { plan } : {}),
    };
    await writeFile(join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    return manifest;
  }
  async load(id: string): Promise<CheckpointManifest> {
    const manifest = JSON.parse(await readFile(join(this.path(id), "manifest.json"), "utf8")) as CheckpointManifest;
    if (manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error(`invalid checkpoint: ${id}`);
    for (const file of manifest.files) {
      if (!safeRelative(file.path)) throw new Error(`unsafe path in checkpoint ${id}: ${file.path}`);
    }
    return manifest;
  }
  async list(): Promise<CheckpointManifest[]> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return [];
    }
    const manifests: CheckpointManifest[] = [];
    for (const name of names.sort().reverse()) {
      try {
        manifests.push(await this.load(name));
      } catch {
        // Ignore partial/corrupt checkpoints in listings.
      }
    }
    return manifests;
  }
  async diff(id: string): Promise<CheckpointDiff> {
    const manifest = await this.load(id);
    const current = await scanWorkspace(this.cwd);
    const before = new Map(manifest.files.map((file) => [file.path, file.sha256]));
    const after = new Map(current.files.map((file) => [file.path, file.sha256]));
    const added = [...after.keys()].filter((path) => !before.has(path)).sort();
    const deleted = [...before.keys()].filter((path) => !after.has(path)).sort();
    const modified = [...after.keys()].filter((path) => before.has(path) && before.get(path) !== after.get(path)).sort();
    return { added, modified, deleted };
  }
  /** Restore into a new/empty directory only. The live workspace is never touched. */
  async restore(id: string, destination: string): Promise<RestoreResult> {
    const manifest = await this.load(id);
    if (manifest.plan && !/^[a-zA-Z0-9_-]+$/.test(manifest.plan.id)) throw new Error(`invalid plan id in checkpoint: ${manifest.plan.id}`);
    const output = resolve(destination);
    const workspace = await canonicalPath(this.cwd);
    const canonicalOutput = await canonicalPath(output);
    if (canonicalOutput === workspace || canonicalOutput.startsWith(`${workspace}${sep}`)) {
      throw new Error(`checkpoint restore must target a directory outside the workspace: ${output}`);
    }
    await mkdir(output, { recursive: true });
    const existing = await readdir(output);
    if (existing.length > 0) throw new Error(`refusing to restore into non-empty directory: ${output}`);
    for (const file of manifest.files) {
      const target = join(output, file.path);
      await mkdir(join(target, ".."), { recursive: true });
      await copyFile(join(this.path(id), "files", file.path), target);
      await chmod(target, file.mode);
    }
    if (manifest.plan) {
      const planPath = join(output, ".auriga", "plans", `${manifest.plan.id}.json`);
      await mkdir(join(planPath, ".."), { recursive: true });
      await writeFile(planPath, `${JSON.stringify(manifest.plan, null, 2)}\n`, "utf8");
    }
    return { id, destination: output, files: manifest.files.length, ...(manifest.plan ? { plan: manifest.plan } : {}) };
  }
}

export function formatCheckpointDiff(diff: CheckpointDiff): string {
  const lines = ["Workspace differences since checkpoint:"];
  for (const [label, paths] of [["added", diff.added], ["modified", diff.modified], ["deleted", diff.deleted]] as const) {
    lines.push(`  ${label}: ${paths.length}`);
    for (const path of paths.slice(0, 50)) lines.push(`    ${path}`);
    if (paths.length > 50) lines.push(`    ... ${paths.length - 50} more`);
  }
  return lines.join("\n");
}
