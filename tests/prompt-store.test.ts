import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPromptFile, savePromptFile } from "../src/improvement/prompt-store.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";
import { SYSTEM_PROMPT } from "../src/session.js";

describe("prompt-store", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "auriga-prompt-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("seeds the baseline prompt when the file is absent", () => {
    const p = loadPromptFile(join(dir, "prompt.json"));
    expect(p.current()).toBe(SYSTEM_PROMPT);
    expect(p.history()).toHaveLength(1);
  });

  it("round-trips the full version history", () => {
    const path = join(dir, "prompt.json");
    const p = new VersionedPrompt(SYSTEM_PROMPT);
    p.apply(`${SYSTEM_PROMPT}\n\nNever invent tool names.`, "p-1");
    savePromptFile(path, p);

    const loaded = loadPromptFile(path);
    expect(loaded.current()).toBe(p.current());
    expect(loaded.history()).toHaveLength(2);
    expect(loaded.history()[1]).toMatchObject({ proposalId: "p-1", version: 2 });
  });

  it("rejects malformed prompt files", () => {
    const notJson = join(dir, "bad.json");
    writeFileSync(notJson, "{not json", "utf8");
    expect(() => loadPromptFile(notJson)).toThrow(/not valid JSON/);

    const emptyVersions = join(dir, "empty.json");
    writeFileSync(emptyVersions, '{"versions":[]}', "utf8");
    expect(() => loadPromptFile(emptyVersions)).toThrow(/non-empty array/);
  });
});
