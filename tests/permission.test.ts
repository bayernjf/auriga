import { describe, expect, it } from "vitest";
import { DangerLevelPermission } from "../src/permission/danger-level.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { readFileTool } from "../src/tools/builtin/read-file.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import type { DangerLevel, Tool, ToolCall, ToolContext } from "../src/types.js";

const call: ToolCall = { id: "1", name: "x", arguments: {} };
const ctx: ToolContext = { cwd: "/tmp" };

function makeTool(name: string, dangerLevel: DangerLevel): Tool {
  return {
    name,
    description: "test",
    inputSchema: { type: "object", properties: {} },
    dangerLevel,
    async execute() {
      return { ok: true, output: "ran", truncated: false };
    },
  };
}

describe("DangerLevelPermission", () => {
  it("allows tools at or below the max level and blocks the rest", () => {
    const p = new DangerLevelPermission(1);
    expect(p.check(makeTool("a", 0), call, ctx).allowed).toBe(true);
    expect(p.check(makeTool("b", 1), call, ctx).allowed).toBe(true);
    expect(p.check(makeTool("c", 2), call, ctx).allowed).toBe(false);
    expect(p.check(makeTool("d", 3), call, ctx).allowed).toBe(false);
  });

  it("treats a missing dangerLevel as D3 (fail-closed)", () => {
    const p = new DangerLevelPermission(2);
    const tool: Tool = {
      name: "undeclared",
      description: "",
      inputSchema: {},
      async execute() {
        return { ok: true, output: "", truncated: false };
      },
    };
    expect(p.check(tool, call, ctx).allowed).toBe(false);
    expect(p.check(tool, call, ctx).reason).toContain("danger level 3");
  });

  it("allows everything at D3", () => {
    const p = new DangerLevelPermission(3);
    expect(p.check(makeTool("d", 3), call, ctx).allowed).toBe(true);
  });
});

describe("DefaultToolExecutor permission gate", () => {
  it("blocks an over-level tool without executing it", async () => {
    let executed = false;
    const tool: Tool = {
      name: "dangerous",
      description: "",
      inputSchema: {},
      dangerLevel: 3,
      async execute() {
        executed = true;
        return { ok: true, output: "ran", truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(tool);
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(0));
    const result = await executor.run({ id: "1", name: "dangerous", arguments: {} }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("danger level 3");
    expect(executed).toBe(false);
  });

  it("executes a tool at the allowed level", async () => {
    const registry = new MapToolRegistry();
    registry.register(makeTool("safe", 0));
    const executor = new DefaultToolExecutor(registry, 8000, new DangerLevelPermission(0));
    const result = await executor.run({ id: "1", name: "safe", arguments: {} }, ctx);
    expect(result.ok).toBe(true);
    expect(result.output).toBe("ran");
  });

  it("keeps M1 behavior (no permission = allow all)", async () => {
    const registry = new MapToolRegistry();
    registry.register(makeTool("any", 3));
    const executor = new DefaultToolExecutor(registry, 8000);
    const result = await executor.run({ id: "1", name: "any", arguments: {} }, ctx);
    expect(result.ok).toBe(true);
  });
});

describe("builtin tool danger levels", () => {
  it("declares read_file=D0, write_file=D1, run_shell=D3", () => {
    expect(readFileTool.dangerLevel).toBe(0);
    expect(writeFileTool.dangerLevel).toBe(1);
    expect(runShellTool.dangerLevel).toBe(3);
  });
});
