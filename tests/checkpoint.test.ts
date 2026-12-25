import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckpointStore } from "../src/checkpoint/checkpoint.js";
import { PlanStore, type PlanDraft } from "../src/plan/plan.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "auriga-checkpoint-")));
  dirs.push(dir);
  return dir;
}
function write(root: string, path: string, content: string): void {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const draft: PlanDraft = { goal: "Test", steps: [{ title: "One" }] };

describe("CheckpointStore", () => {
  it("snapshots workspace files and plan state while skipping generated and symlinked paths", async () => {
    const cwd = tempDir();
    write(cwd, "src/a.ts", "export const a = 1;\n");
    write(cwd, "node_modules/dep.ts", "ignored\n");
    write(cwd, ".auriga/plans/x.json", "ignored\n");
    write(cwd, ".env.local", "SECRET=do-not-copy\n");
    const outside = tempDir();
    write(outside, "secret.ts", "secret\n");
    symlinkSync(outside, join(cwd, "linked"));
    const plan = await new PlanStore(cwd).create(draft, "plan-cp");
    const checkpoint = await new CheckpointStore(cwd).create(plan);
    expect(checkpoint.files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(checkpoint.skipped.some((item) => item.reason === "symlink")).toBe(true);
    expect(checkpoint.skipped.some((item) => item.reason === "potential credential file")).toBe(true);
    expect(checkpoint.plan?.id).toBe("plan-cp");
    expect((await new CheckpointStore(cwd).list()).map((item) => item.id)).toEqual([checkpoint.id]);
  });

  it("reports added, modified and deleted files against the live workspace", async () => {
    const cwd = tempDir();
    write(cwd, "same.ts", "same\n");
    write(cwd, "modified.ts", "before\n");
    write(cwd, "deleted.ts", "delete\n");
    const store = new CheckpointStore(cwd);
    const checkpoint = await store.create();
    write(cwd, "modified.ts", "after\n");
    write(cwd, "added.ts", "added\n");
    rmSync(join(cwd, "deleted.ts"));
    expect(await store.diff(checkpoint.id)).toEqual({
      added: ["added.ts"],
      modified: ["modified.ts"],
      deleted: ["deleted.ts"],
    });
  });

  it("restores only into a new or empty directory and never changes the workspace", async () => {
    const cwd = tempDir();
    write(cwd, "src/a.ts", "before\n");
    chmodSync(join(cwd, "src/a.ts"), 0o755);
    const store = new CheckpointStore(cwd);
    const plan = await new PlanStore(cwd).create(draft, "plan-restore");
    const checkpoint = await store.create(plan);
    write(cwd, "src/a.ts", "after\n");
    const output = join(tempDir(), "restored");
    const result = await store.restore(checkpoint.id, output);
    expect(result.files).toBe(1);
    expect(result.plan?.id).toBe("plan-restore");
    expect(JSON.parse(readFileSync(join(output, ".auriga/plans/plan-restore.json"), "utf8")).id).toBe("plan-restore");
    expect(readFileSync(join(output, "src/a.ts"), "utf8")).toBe("before\n");
    expect(statSync(join(output, "src/a.ts")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(cwd, "src/a.ts"), "utf8")).toBe("after\n");
    await expect(store.restore(checkpoint.id, output)).rejects.toThrow(/non-empty/);
    await expect(store.restore(checkpoint.id, join(cwd, "restore-here"))).rejects.toThrow(/outside the workspace/);
    const workspaceLink = join(tempDir(), "workspace-link");
    symlinkSync(cwd, workspaceLink);
    await expect(store.restore(checkpoint.id, join(workspaceLink, "restored"))).rejects.toThrow(/outside the workspace/);
  });

  it("rejects unsafe paths in a tampered manifest", async () => {
    const cwd = tempDir();
    write(cwd, "a.ts", "a\n");
    const store = new CheckpointStore(cwd);
    const checkpoint = await store.create();
    const manifestPath = join(store.path(checkpoint.id), "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.files[0].path = "../escape.ts";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await expect(store.load(checkpoint.id)).rejects.toThrow(/unsafe path/);
  });
});
