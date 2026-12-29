import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRegistry, buildRuntime } from "../src/host/runtime.js";
import { MockAdapter } from "../src/model/mock.js";
import { SemanticMemoryStore } from "../src/memory/semantic-store.js";
import { makeTempDir } from "./helpers/run-cli.js";
import type { Permission, PermissionDecision, Tool, ToolCall, ToolContext, ToolResult } from "../src/types.js";
import type { Skill } from "../src/skill/types.js";

const model = new MockAdapter([{ role: "assistant", content: "Done." }]);
const base = { cwd: "/tmp", maxTurns: 5, maxOutputTokens: 1000, dangerLevel: 3 as const, model };

const skill: Skill = { name: "demo", description: "a demo skill", dir: "/tmp/demo", body: "do the thing" };

function toolNames(registry: { list(): Tool[] }): string[] {
  return registry.list().map((t) => t.name).sort();
}

describe("buildRegistry", () => {
  it("registers the built-in tools", () => {
    expect(toolNames(buildRegistry())).toEqual([
      "edit_file",
      "http_fetch",
      "query_sqlite",
      "read_csv",
      "read_dir",
      "read_docx",
      "read_file",
      "read_pdf",
      "read_pptx",
      "read_xlsx",
      "run_shell",
      "search_files",
      "write_file",
    ]);
  });

  it("adds the skill and memory tools when they are configured", () => {
    const store = SemanticMemoryStore.create(`${makeTempDir("auriga-runtime-")}/memory.jsonl`);
    const names = toolNames(buildRegistry({ skills: [skill], memory: store }));
    expect(names).toContain("read_skill");
    expect(names).toContain("read_memory");
  });

  it("gives every session its own registry", () => {
    const a = buildRegistry();
    const b = buildRegistry();
    a.register({
      name: "session_only",
      description: "registered after the fact",
      inputSchema: { type: "object" },
      execute: async () => ({ ok: true, output: "", truncated: false }),
    });
    expect(toolNames(a)).toContain("session_only");
    expect(toolNames(b)).not.toContain("session_only");
  });
});

describe("buildRuntime", () => {
  it("carries the session config", () => {
    const runtime = buildRuntime({ ...base, cwd: "/work", maxTurns: 7, maxOutputTokens: 42 });
    expect(runtime.config).toEqual({ cwd: "/work", maxTurns: 7, maxOutputTokens: 42 });
  });

  it("builds an assembler around the session's system prompt and skills", async () => {
    const runtime = buildRuntime({ ...base, systemPrompt: "be brief", skills: [skill] });
    const messages = await runtime.assembler.build(
      { id: "s", config: runtime.config, messages: [{ role: "user", content: "hi" }], turns: 0 },
      runtime.registry.list(),
    );
    expect(messages[0]?.role).toBe("system");
    expect(messages[0]?.content).toContain("be brief");
    expect(messages[0]?.content).toContain("- demo: a demo skill");
    expect(messages[1]).toEqual({ role: "user", content: "hi" });
  });

  it("puts the memory index into the system prompt after AGENTS.md", async () => {
    const runtime = buildRuntime({
      ...base,
      systemPrompt: "be brief",
      agentsMd: "repo rules",
      memoryIndex: "# Memory index · 1 active\n\n## user (1)\n\n- [m_1] 附信心指数 (2026-12-02)",
    });
    const messages = await runtime.assembler.build(
      { id: "s", config: runtime.config, messages: [{ role: "user", content: "hi" }], turns: 0 },
      runtime.registry.list(),
    );
    const system = String(messages[0]?.content);
    expect(system).toContain("repo rules");
    expect(system).toContain("Memory (index only; read_memory for the full entry):");
    expect(system).toContain("[m_1] 附信心指数");
    expect(system.indexOf("repo rules")).toBeLessThan(system.indexOf("Memory (index only"));
  });

  it("adds no memory section when the index is absent", async () => {
    const runtime = buildRuntime({ ...base, systemPrompt: "be brief" });
    const messages = await runtime.assembler.build(
      { id: "s", config: runtime.config, messages: [{ role: "user", content: "hi" }], turns: 0 },
      runtime.registry.list(),
    );
    expect(String(messages[0]?.content)).not.toContain("Memory (index only");
  });

  it("falls back to the danger-level threshold", async () => {
    const dir = makeTempDir("auriga-runtime-");
    const file = join(dir, "note.txt");
    writeFileSync(file, "hello");
    const runtime = buildRuntime({ ...base, dangerLevel: 0 });

    // D0 is allowed at level 0, so the read reaches the tool and returns its output.
    const read = await runtime.executor.run({ id: "1", name: "read_file", arguments: { path: file } }, { cwd: dir });
    expect(read.ok).toBe(true);
    expect(read.output).toContain("hello");

    // D1 is not: the call is denied before the tool runs, so nothing is written.
    const write = await runtime.executor.run({ id: "2", name: "write_file", arguments: { path: join(dir, "new.txt"), content: "y" } }, { cwd: dir });
    expect(write.ok).toBe(false);
    expect(write.error).toContain("danger level");
    expect(existsSync(join(dir, "new.txt"))).toBe(false);
  });

  it("uses an injected permission instead of the threshold", async () => {
    const seen: string[] = [];
    const permission: Permission = {
      check(tool: Tool, _call: ToolCall, _ctx: ToolContext): PermissionDecision {
        seen.push(tool.name);
        return { allowed: false, reason: "the host said no" };
      },
    };
    const runtime = buildRuntime({ ...base, permission });
    const result = await runtime.executor.run({ id: "1", name: "read_file", arguments: { path: "x" } }, { cwd: "/tmp" });

    expect(seen).toEqual(["read_file"]);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("the host said no");
  });

  it("passes the executor tool timeout into the runtime", async () => {
    const runtime = buildRuntime({ ...base, toolTimeoutMs: 25 });
    runtime.registry.register({
      name: "hang",
      description: "never settles",
      inputSchema: { type: "object" },
      execute: () => new Promise<ToolResult>(() => {}),
    });

    const result = await runtime.executor.run({ id: "1", name: "hang", arguments: {} }, { cwd: "/tmp" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('tool "hang" timed out after 25ms');
  });

  it("keeps two sessions independent", () => {
    const a = buildRuntime(base);
    const b = buildRuntime(base);
    a.registry.register({
      name: "only_in_a",
      description: "session scoped",
      inputSchema: { type: "object" },
      execute: async () => ({ ok: true, output: "", truncated: false }),
    });
    expect(toolNames(a.registry)).toContain("only_in_a");
    expect(toolNames(b.registry)).not.toContain("only_in_a");
    expect(a.executor).not.toBe(b.executor);
  });

  it("enables the repository map assembler only when requested", async () => {
    const plain = buildRuntime({ ...base, cwd: "/work", maxTurns: 7, maxOutputTokens: 42 });
    expect(plain.assembler.constructor.name).toBe("FullReplayAssembler");
    const mapped = buildRuntime({ ...base, cwd: "/work", maxTurns: 7, maxOutputTokens: 42, repoMap: {} });
    expect(mapped.assembler.constructor.name).toBe("RepoMapAssembler");
  });

  it("summarises only when compression is asked for", () => {
    const plain = buildRuntime(base);
    const compressed = buildRuntime({ ...base, compress: 4 });
    expect(compressed.assembler).not.toBe(plain.assembler);
    expect(plain.assembler.constructor.name).toBe("FullReplayAssembler");
    expect(compressed.assembler.constructor.name).toBe("CompressingAssembler");
  });
});
