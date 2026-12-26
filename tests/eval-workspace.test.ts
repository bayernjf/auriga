import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { materializeWorkspaceDirs } from "../src/eval/workspace.js";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("eval workspace dependencies", () => {
  it("materialises node_modules without host symlinks and aliases the legacy model-kit scope", () => {
    const repo = tempDir("auriga-ws-repo-");
    const ws = tempDir("auriga-ws-work-");
    mkdirSync(join(repo, "node_modules", "@bayjf", "model-kit"), { recursive: true });
    mkdirSync(join(repo, "node_modules", "@model-hub"), { recursive: true });
    mkdirSync(join(repo, "node_modules", "dep", "bin"), { recursive: true });
    mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(repo, "node_modules", "@bayjf", "model-kit", "package.json"), '{"name":"@bayjf/model-kit"}', "utf8");
    writeFileSync(join(repo, "node_modules", "dep", "package.json"), '{"name":"dep"}', "utf8");
    writeFileSync(join(repo, "node_modules", "dep", "bin", "tool.cjs"), "module.exports = 1;\n", "utf8");
    // npm bin links are relative; materialising must preserve that shape.
    symlinkSync("../dep/bin/tool.cjs", join(repo, "node_modules", ".bin", "tool"));

    materializeWorkspaceDirs(repo, ws);

    expect(existsSync(join(ws, "node_modules", "@bayjf", "model-kit", "package.json"))).toBe(true);
    expect(readFileSync(join(ws, "node_modules", "@model-hub", "model-kit", "package.json"), "utf8")).toContain(
      "@bayjf/model-kit",
    );
    expect(lstatSync(join(ws, "node_modules")).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(ws, "node_modules", "dep")).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(ws, "node_modules", "@bayjf", "model-kit")).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(ws, "node_modules", "@model-hub")).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(ws, "node_modules", "@model-hub", "model-kit")).isSymbolicLink()).toBe(false);
    expect(readlinkSync(join(ws, "node_modules", ".bin", "tool"))).toBe("../dep/bin/tool.cjs");
    expect(() => lstatSync(join(repo, "node_modules", "@model-hub", "model-kit"))).toThrow();

    // Writes inside the workspace copy must never modify the host checkout.
    writeFileSync(join(ws, "node_modules", "dep", "package.json"), '{"name":"changed"}', "utf8");
    expect(readFileSync(join(repo, "node_modules", "dep", "package.json"), "utf8")).toContain('"dep"');
  });
});
