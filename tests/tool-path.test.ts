import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { credentialPathReason, resolveWithinCwd } from "../src/tools/path.js";
import { readFileTool } from "../src/tools/builtin/read-file.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import type { ToolContext } from "../src/types.js";

/**
 * The archived original refused every dotfile segment; this refuses the
 * credential carriers instead, so a normal `.gitignore` still reads while
 * `.env` does not. Both halves need pinning: over-blocking breaks ordinary
 * repo work just as silently as under-blocking leaks a key.
 */
describe("credential paths", () => {
  it("refuses the credential carriers", () => {
    for (const rel of [
      ".env",
      ".env.local",
      "config/.env.production",
      ".git/config",
      ".ssh/id_ed25519",
      ".aws/credentials",
      ".npmrc",
      ".netrc",
      "id_rsa",
      "deploy/server.pem",
      "certs/client.p12",
      ".jwt-secret",
    ]) {
      expect(credentialPathReason(`/work/${rel}`), rel).not.toBeNull();
    }
  });

  it("leaves ordinary dotfiles and normal paths readable", () => {
    for (const rel of [
      ".gitignore",
      ".github/workflows/ci.yml",
      ".editorconfig",
      "src/index.ts",
      "README.md",
      "notes/deploy.md",
    ]) {
      expect(credentialPathReason(`/work/${rel}`), rel).toBeNull();
    }
  });
});

describe("file tools on a credential path", () => {
  let dir: string;
  let ctx: ToolContext;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "auriga-path-"));
    ctx = { cwd: dir };
    writeFileSync(join(dir, ".env"), "SECRET=hunter2\n");
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  });

  afterEach(() => {
    // The temp dir holds a fake secret; nothing to clean beyond the OS temp.
  });

  it("refuses to read a dotenv file and says why", async () => {
    const result = await readFileTool.execute({ path: ".env" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("dotenv");
    expect(result.output).toBe("");
  });

  it("still reads an ordinary dotfile", async () => {
    const result = await readFileTool.execute({ path: ".gitignore" }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output).toContain("node_modules");
  });

  it("refuses to overwrite a dotenv file", async () => {
    const result = await writeFileTool.execute({ path: ".env", content: "SECRET=overwritten\n" }, ctx);
    expect(result.ok).toBe(false);
  });

  it("keeps the plain out-of-cwd refusal for escaping paths", () => {
    expect(resolveWithinCwd("/work", "../etc/passwd")).toBeNull();
    expect(resolveWithinCwd("/work", "/etc/passwd")).toBeNull();
  });
});

describe("symlinks cannot escape the cwd", () => {
  let root: string;
  let cwd: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "auriga-symlink-"));
    cwd = join(root, "cwd");
    outside = join(root, "outside");
    mkdirSync(cwd);
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "outside secret\n");
    symlinkSync(outside, join(cwd, "link"), "dir");
    symlinkSync(join(outside, "secret.txt"), join(cwd, "file-link.txt"), "file");
    mkdirSync(join(cwd, "inner"));
    writeFileSync(join(cwd, "inner", "ok.txt"), "inside\n");
    symlinkSync(join(cwd, "inner"), join(cwd, "inside-link"), "dir");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses a path that traverses a symlink to outside the cwd", async () => {
    expect(resolveWithinCwd(cwd, "link/secret.txt")).toBeNull();
    expect(resolveWithinCwd(cwd, "link/new-file.txt")).toBeNull();
    expect(resolveWithinCwd(cwd, "file-link.txt")).toBeNull();

    const read = await readFileTool.execute({ path: "link/secret.txt" }, { cwd });
    expect(read.ok).toBe(false);
    expect(read.output).toBe("");

    const write = await writeFileTool.execute({ path: "link/pwn.txt", content: "x" }, { cwd });
    expect(write.ok).toBe(false);
    expect(existsSync(join(outside, "pwn.txt"))).toBe(false);

    const overwrite = await writeFileTool.execute({ path: "file-link.txt", content: "pwn" }, { cwd });
    expect(overwrite.ok).toBe(false);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("outside secret\n");
  });

  it("still allows a symlink whose target stays inside the cwd", async () => {
    expect(resolveWithinCwd(cwd, "inside-link/ok.txt")).toBe(join(cwd, "inside-link", "ok.txt"));
    const read = await readFileTool.execute({ path: "inside-link/ok.txt" }, { cwd });
    expect(read.ok).toBe(true);
    expect(read.output).toContain("inside");
  });
});
