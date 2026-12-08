import { mkdtempSync, writeFileSync } from "node:fs";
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
