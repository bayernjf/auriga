import { describe, expect, it, vi } from "vitest";
import { DangerLevelPermission } from "../src/permission/danger-level.js";
import { InteractivePermission } from "../src/permission/ask.js";
import type { Tool, ToolCall, ToolContext } from "../src/types.js";

const ctx: ToolContext = { cwd: "/tmp" };

function tool(name: string, dangerLevel: 0 | 1 | 2 | 3): Tool {
  return {
    name,
    description: `${name} tool`,
    dangerLevel,
    inputSchema: { type: "object", properties: {} },
    execute: async () => ({ ok: true, output: "", truncated: false }),
  };
}

const shell = tool("run_shell", 3);
const reader = tool("read_file", 0);
const call: ToolCall = { id: "c1", name: "run_shell", arguments: { command: "ls" } };

describe("InteractivePermission", () => {
  it("passes through what the level policy already allows", async () => {
    const asker = vi.fn();
    const permission = new InteractivePermission(new DangerLevelPermission(1));
    permission.setAsker(asker);
    await expect(permission.check(reader, call, ctx)).resolves.toEqual({ allowed: true });
    expect(asker).not.toHaveBeenCalled();
  });

  it("fails closed without an asker", async () => {
    const permission = new InteractivePermission(new DangerLevelPermission(1));
    const decision = await permission.check(shell, call, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("danger level 3");
  });

  it("allows one call on yes without remembering it", async () => {
    const permission = new InteractivePermission(new DangerLevelPermission(1));
    const asker = vi.fn(async () => "yes" as const);
    permission.setAsker(asker);
    await expect(permission.check(shell, call, ctx)).resolves.toEqual({ allowed: true });
    await permission.check(shell, call, ctx);
    expect(asker).toHaveBeenCalledTimes(2);
    expect(permission.alwaysAllowed).toEqual([]);
  });

  it("remembers only the tool answered with always", async () => {
    const permission = new InteractivePermission(new DangerLevelPermission(1));
    const asker = vi.fn(async () => "always" as const);
    permission.setAsker(asker);
    await expect(permission.check(shell, call, ctx)).resolves.toEqual({ allowed: true });
    await expect(permission.check(shell, call, ctx)).resolves.toEqual({ allowed: true });
    expect(asker).toHaveBeenCalledTimes(1);
    expect(permission.alwaysAllowed).toEqual(["run_shell"]);

    // Another tool still asks: "always" is per tool, not a session-wide bypass.
    const writer = tool("write_file", 2);
    await permission.check(writer, { id: "c2", name: "write_file", arguments: {} }, ctx);
    expect(asker).toHaveBeenCalledTimes(2);
  });

  it("keeps a no as a denial with the person's answer attached", async () => {
    const permission = new InteractivePermission(new DangerLevelPermission(1));
    permission.setAsker(async () => "no");
    const decision = await permission.check(shell, call, ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("declined by user");
  });

  it("hands the live ceiling to the level policy", async () => {
    const levels = new DangerLevelPermission(1);
    const permission = new InteractivePermission(levels);
    expect(permission.ceiling).toBe(1);
    permission.setMaxLevel(3);
    expect(permission.ceiling).toBe(3);
    await expect(permission.check(shell, call, ctx)).resolves.toEqual({ allowed: true });
  });
});
