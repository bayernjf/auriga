import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GENESIS_HASH, canonicalJson, chainEvents, computeEventHash, sealEvent, verifyLogChain } from "../src/log/hash-chain.js";
import { FileEventLog } from "../src/log/file-event-log.js";
import type { LogEvent } from "../src/log/events.js";

const goal = (content: string): LogEvent => ({ type: "goal", message: { role: "user", content } });
const assistant = (content: string): LogEvent => ({ type: "assistant", message: { role: "assistant", content } });
const usage = (total: number): LogEvent => ({ type: "usage", usage: { promptTokens: total, completionTokens: 0, totalTokens: total } });

describe("canonicalJson", () => {
  it("sorts object keys at every depth and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: "x" } })).toBe('{"a":{"c":"x","d":[2,1]},"b":1}');
    expect(canonicalJson({ a: { c: "x", d: [2, 1] }, b: 1 })).toBe(canonicalJson({ b: 1, a: { d: [2, 1], c: "x" } }));
  });

  it("drops undefined object fields the way JSON.stringify does", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe("hash chain", () => {
  it("seals events into a verifiable chain from genesis", () => {
    const sealed = chainEvents([goal("a"), assistant("b")]);
    expect(sealed[0]!.prevHash).toBe(GENESIS_HASH);
    expect(sealed[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sealed[1]!.prevHash).toBe(sealed[0]!.hash);

    const result = verifyLogChain(sealed.map((e) => JSON.stringify(e)).join("\n"));
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.chained).toBe(2);
    expect(result.unchained).toBe(0);
    expect(result.headHash).toBe(sealed[1]!.hash);
  });

  it("hashes the same event the same way regardless of key order", () => {
    const a: LogEvent = { type: "goal", message: { role: "user", content: "hi" } };
    const b = { message: { content: "hi", role: "user" }, type: "goal" } as LogEvent;
    expect(computeEventHash(GENESIS_HASH, a)).toBe(computeEventHash(GENESIS_HASH, b));
  });

  it("replaces existing chain fields instead of hashing them", () => {
    const once = sealEvent(goal("a"), GENESIS_HASH);
    const again = sealEvent(once, GENESIS_HASH);
    expect(again.hash).toBe(once.hash);
    expect(verifyLogChain(JSON.stringify(again)).ok).toBe(true);
  });

  it("detects an edited event at its line", () => {
    const sealed = chainEvents([goal("a"), assistant("b"), usage(10)]);
    const lines = sealed.map((e) => JSON.stringify(e));
    lines[1] = lines[1]!.replace('"b"', '"B"');
    const result = verifyLogChain(lines.join("\n"));
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({ line: 2, kind: "hash-mismatch" }),
    ]);
  });

  it("detects a removed line at the next line", () => {
    const sealed = chainEvents([goal("a"), assistant("b"), usage(10)]);
    const lines = sealed.map((e) => JSON.stringify(e));
    lines.splice(1, 1);
    const result = verifyLogChain(lines.join("\n"));
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining({ line: 2, kind: "prev-mismatch" })]);
    expect(result.issues[0]!.detail).toContain("line 1");
  });

  it("detects reordered lines", () => {
    const sealed = chainEvents([goal("a"), assistant("b"), usage(10)]);
    const lines = [sealed[0], sealed[2], sealed[1]].map((e) => JSON.stringify(e));
    const result = verifyLogChain(lines.join("\n"));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.line)).toContain(2);
  });

  it("detects an unchained line inserted inside a chain", () => {
    const sealed = chainEvents([goal("a"), usage(10)]);
    const lines = [JSON.stringify(sealed[0]), JSON.stringify(assistant("injected")), JSON.stringify(sealed[1])];
    const result = verifyLogChain(lines.join("\n"));
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining({ line: 2, kind: "missing-hash" })]);
  });

  it("reports a truncated last line with its line number", () => {
    const sealed = chainEvents([goal("a"), assistant("b")]);
    const content = `${sealed.map((e) => JSON.stringify(e)).join("\n")}\n{"type":"usage","usa`;
    const result = verifyLogChain(content);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining({ line: 3, kind: "corrupt" })]);
  });

  it("accepts a legacy unchained prefix and reports it as such", () => {
    const legacy = [JSON.stringify(goal("old")), JSON.stringify(assistant("old"))];
    const tail = chainEvents([usage(5)]).map((e) => JSON.stringify(e));
    const result = verifyLogChain([...legacy, ...tail].join("\n"));
    expect(result.ok).toBe(true);
    expect(result.unchained).toBe(2);
    expect(result.chained).toBe(1);
  });

  it("flags a chain that does not start at genesis", () => {
    const sealed = chainEvents([goal("a")]);
    const result = verifyLogChain(JSON.stringify({ ...sealed[0], prevHash: "f".repeat(64) }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.kind)).toContain("prev-mismatch");
  });
});

describe("FileEventLog hash chain", () => {
  const withDir = (fn: (dir: string) => void): void => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-chain-"));
    try {
      fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("writes a chained log that verifies and reloads with the same events", () => {
    withDir((dir) => {
      const path = join(dir, "log.jsonl");
      const log = FileEventLog.create(path);
      log.append(goal("fix"));
      log.append(assistant("done"));
      const restored = FileEventLog.load(path);
      expect(restored.events).toEqual(log.events);
      const result = verifyLogChain(readFileSync(path, "utf8"));
      expect(result.ok).toBe(true);
      expect(result.chained).toBe(2);
    });
  });

  it("starts a new chain from genesis when appending to a legacy log", () => {
    withDir((dir) => {
      const path = join(dir, "log.jsonl");
      writeFileSync(path, `${JSON.stringify({ type: "goal", message: { role: "user", content: "old" }, at: 1 })}\n`);
      const log = FileEventLog.load(path);
      log.append(assistant("new"));
      const content = readFileSync(path, "utf8");
      const result = verifyLogChain(content);
      expect(result.ok).toBe(true);
      expect(result.unchained).toBe(1);
      expect(result.chained).toBe(1);
      expect(log.events.at(-1)!.prevHash).toBe(GENESIS_HASH);
    });
  });

  it("re-chains parent and child on rotate so both files verify", () => {
    withDir((dir) => {
      const path = join(dir, "log.jsonl");
      const parentPath = join(dir, "log.parent.jsonl");
      const log = FileEventLog.create(path);
      log.append(goal("one"));
      log.append(assistant("two"));
      log.append(usage(3));
      const child = log.rotate("summary", 1, parentPath);
      const childContent = readFileSync(path, "utf8");
      const parentContent = readFileSync(parentPath, "utf8");
      expect(verifyLogChain(parentContent).ok).toBe(true);
      const childCheck = verifyLogChain(childContent);
      expect(childCheck.ok).toBe(true);
      expect(childCheck.chained).toBe(2);
      // The next append continues the chain that is on disk, not the pre-rotate hashes.
      child.append(assistant("after"));
      const after = verifyLogChain(readFileSync(path, "utf8"));
      expect(after.ok).toBe(true);
      expect(after.chained).toBe(3);
    });
  });
});