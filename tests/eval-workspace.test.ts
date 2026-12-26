import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { linkWorkspaceDirs } from "../src/eval/workspace.js";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("eval workspace dependency links", () => {
  it("aliases the legacy @model-hub/model-kit scope without mutating the repo", () => {
    const repo = tempDir("auriga-ws-repo-");
    const ws = tempDir("auriga-ws-work-");
    mkdirSync(join(repo, "node_modules", "@bayjf", "model-kit"), { recursive: true });
    writeFileSync(join(repo, "node_modules", "@bayjf", "model-kit", "package.json"), '{"name":"@bayjf/model-kit"}', "utf8");
    mkdirSync(join(repo, "node_modules", "@model-hub"), { recursive: true });

    linkWorkspaceDirs(repo, ws);

    expect(existsSync(join(ws, "node_modules", "@bayjf", "model-kit", "package.json"))).toBe(true);
    expect(readFileSync(join(ws, "node_modules", "@model-hub", "model-kit", "package.json"), "utf8")).toContain(
      "@bayjf/model-kit",
    );
    expect(lstatSync(join(ws, "node_modules", "@model-hub")).isSymbolicLink()).toBe(false);
    expect(() => lstatSync(join(repo, "node_modules", "@model-hub", "model-kit"))).toThrow();
  });
});
