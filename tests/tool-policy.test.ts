import { describe, expect, it } from "vitest";
import { DangerLevelPermission } from "../src/permission/danger-level.js";
import { PolicyPermission, type PolicyRule } from "../src/permission/policy.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import type { DangerLevel, Tool, ToolCall, ToolContext } from "../src/types.js";

const ctx: ToolContext = { cwd: "/tmp" };

function makeTool(name: string, dangerLevel?: DangerLevel): Tool {
  return {
    name,
    description: "test",
    inputSchema: { type: "object", properties: {} },
    ...(dangerLevel === undefined ? {} : { dangerLevel }),
    async execute() {
      return { ok: true, output: "ran", truncated: false };
    },
  };
}

const call: ToolCall = { id: "1", name: "write_file", arguments: { path: "/tmp/a.txt" } };

describe("PolicyPermission — rule evaluation", () => {
  it("denies a matching deny rule", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "run_shell", action: "deny", reason: "no shells here" }] });
    const decision = await p.check(makeTool("run_shell", 3), call, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe("no shells here");
  });

  it("deny wins over a broader allow regardless of rule order", async () => {
    const rules: PolicyRule[] = [
      { tool: "*", action: "allow" },
      { tool: "run_shell", action: "deny" },
    ];
    const p = new PolicyPermission({ rules }, new DangerLevelPermission(3));
    expect((await p.check(makeTool("run_shell", 3), call, ctx)).allowed).toBe(false);
  });

  it("a policy allow still defers to the fallback chain", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "run_shell", action: "allow" }] }, new DangerLevelPermission(0));
    const tool = makeTool("run_shell", 3);
    const decision = await p.check(tool, call, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("danger level 3");
  });

  it("allows directly when there is no fallback and a rule matched", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "read_file", action: "allow" }] });
    expect((await p.check(makeTool("read_file", 0), call, ctx)).allowed).toBe(true);
  });

  it("denies unmatched calls by default (fail-closed)", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "read_file", action: "allow" }] });
    const decision = await p.check(makeTool("write_file", 1), call, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('no policy rule matches "write_file"');
  });

  it("can mark unmatched calls for asking instead of denying", async () => {
    const p = new PolicyPermission({ rules: [], unmatched: "ask" });
    const decision = await p.check(makeTool("write_file", 1), call, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("ask the person at the keyboard");
  });
});

describe("PolicyPermission — rule matching", () => {
  it("matches a path prefix against the call's path argument", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "write_file", action: "deny", pathPrefix: "/etc" }] });
    const blocked = await p.check(makeTool("write_file", 1), { id: "1", name: "write_file", arguments: { path: "/etc/passwd" } }, ctx);
    expect(blocked.allowed).toBe(false);
    const deniedByDefault = await p.check(makeTool("write_file", 1), { id: "2", name: "write_file", arguments: { path: "src/a.ts" } }, ctx);
    // The prefix rule does not match, so the fallback decides; with no fallback
    // the unmatched call is denied for the ordinary reason.
    expect(deniedByDefault.reason).toContain("no policy rule matches");
  });

  it("does not match a path-prefixed rule when the call carries no path", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "run_shell", action: "deny", pathPrefix: "/etc" }] });
    const decision = await p.check(makeTool("run_shell", 3), { id: "1", name: "run_shell", arguments: { command: "ls" } }, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("no policy rule matches");
  });

  it("gates a rule on the tool's declared danger level, treating a missing level as D3", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "*", action: "deny", maxDangerLevel: 3 }] });
    expect((await p.check(makeTool("safe", 0), call, ctx)).allowed).toBe(false);
    expect((await p.check(makeTool("undeclared"), call, ctx)).allowed).toBe(false);
  });

  it("leaves a tool above maxDangerLevel for the fallback", async () => {
    const p = new PolicyPermission({ rules: [{ tool: "*", action: "deny", maxDangerLevel: 0 }] }, new DangerLevelPermission(3));
    expect((await p.check(makeTool("dangerous", 3), call, ctx)).allowed).toBe(true);
  });
});

describe("DefaultToolExecutor — output contract", () => {
  it("returns SCHEMA_VIOLATION instead of the tool's output", async () => {
    const tool: Tool = {
      name: "emit_report",
      description: "",
      inputSchema: {},
      dangerLevel: 0,
      outputContract: { requiredFields: ["title", "summary"] },
      async execute() {
        return { ok: true, output: '{"title":"x"}', truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(tool);
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(3));
    const result = await executor.run({ id: "1", name: "emit_report", arguments: {} }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("SCHEMA_VIOLATION");
    expect(result.error).toContain("missing/empty fields: summary");
  });

  it("passes a conforming output through unchanged", async () => {
    const tool: Tool = {
      name: "emit_report",
      description: "",
      inputSchema: {},
      dangerLevel: 0,
      outputContract: { requiredFields: ["title"] },
      async execute() {
        return { ok: true, output: '{"title":"x"}', truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(tool);
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(3));
    const result = await executor.run({ id: "1", name: "emit_report", arguments: {} }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output).toBe('{"title":"x"}');
  });

  it("does not validate the output of a tool that already failed", async () => {
    const tool: Tool = {
      name: "broken",
      description: "",
      inputSchema: {},
      dangerLevel: 0,
      outputContract: { requiredFields: ["title"] },
      async execute() {
        return { ok: false, output: "", truncated: false, error: "boom" };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(tool);
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(3));
    const result = await executor.run({ id: "1", name: "broken", arguments: {} }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toBe("boom");
  });

  it("validates before truncation so a long valid payload is not rejected", async () => {
    const payload = JSON.stringify({ title: "t", long: "x".repeat(40_000) });
    const tool: Tool = {
      name: "emit_long",
      description: "",
      inputSchema: {},
      dangerLevel: 0,
      outputContract: { requiredFields: ["title"] },
      async execute() {
        return { ok: true, output: payload, truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(tool);
    // A tiny budget truncates the middle; the contract must still pass.
    const executor = new DefaultToolExecutor(registry, 100, new DangerLevelPermission(3));
    const result = await executor.run({ id: "1", name: "emit_long", arguments: {} }, ctx);
    expect(result.ok).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.output).toContain("truncated:");
  });
});
