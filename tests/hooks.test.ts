import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HookRunner, decisionFrom } from "../src/host/hooks/runner.js";
import { parseHookSettings } from "../src/host/hooks/settings.js";
import { SettingsHooks } from "../src/host/hooks/settings-hooks.js";
import type { HookMatcher, HookSettings } from "../src/host/hooks/types.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DangerLevelPermission } from "../src/permission/danger-level.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { FullReplayAssembler } from "../src/session.js";
import type { Message, Tool } from "../src/types.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-hooks-"));
  dirs.push(dir);
  return dir;
}

function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function recorder(path: string): string {
  return `${shq(process.execPath)} -e 'const fs=require("fs");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>fs.appendFileSync(${JSON.stringify(path)},s+"\\n"))'`;
}

function commandHook(command: string): HookMatcher[] {
  return [{ hooks: [{ type: "command", command }] }];
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("hook settings", () => {
  it("parses the six supported events and leaves unknown events alone", () => {
    const settings = parseHookSettings(
      JSON.stringify({
        hooks: {
          SessionStart: [{ matcher: "startup|resume", hooks: [{ type: "command", command: "true" }] }],
          PreToolUse: [{ matcher: "run_shell", hooks: [{ type: "command", command: "true", timeout: 3 }] }],
          FutureEvent: [{ hooks: [{ type: "command", command: "true" }] }],
        },
      }),
    );
    expect(settings.SessionStart?.[0]?.matcher).toBe("startup|resume");
    expect(settings.PreToolUse?.[0]?.hooks[0]?.timeout).toBe(3);
    expect(settings).not.toHaveProperty("FutureEvent");
  });

  it("names bad JSON instead of crashing", () => {
    expect(() => parseHookSettings("{", "settings test")).toThrow("not valid JSON");
  });

  it("rejects a matcher that is not a regex", () => {
    expect(() =>
      parseHookSettings(
        JSON.stringify({ hooks: { PreToolUse: [{ matcher: "[", hooks: [{ type: "command", command: "true" }] }] } }),
      ),
    ).toThrow("invalid regex");
  });

  it("only reads the user-level file when asked to load one", () => {
    const dir = tempDir();
    const path = join(dir, "settings.json");
    writeFileSync(path, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } }));
    expect(parseHookSettings(readFileSync(path, "utf8"))).toHaveProperty("Stop");
  });
});

describe("hook runner", () => {
  it("passes compact JSON on stdin and matches the tool name", async () => {
    const dir = tempDir();
    const seen = join(dir, "events.jsonl");
    const settings: HookSettings = {
      PreToolUse: [
        { matcher: "run_shell", hooks: [{ type: "command", command: recorder(seen) }] },
        { matcher: "write_file", hooks: [{ type: "command", command: `printf ran > ${JSON.stringify(join(dir, "wrong"))}` }] },
      ],
    };
    const runner = new HookRunner(settings, {
      cwd: dir,
      sessionId: "s1",
      transcriptPath: join(dir, "session.jsonl"),
      permissionMode: "default",
    });
    await runner.run(
      "PreToolUse",
      { tool_name: "run_shell", tool_input: { command: "pwd" }, tool_use_id: "t1" },
      "run_shell",
    );
    const payload = JSON.parse(readFileSync(seen, "utf8").trim()) as Record<string, unknown>;
    expect(payload.hook_event_name).toBe("PreToolUse");
    expect(payload.session_id).toBe("s1");
    expect(payload.tool_name).toBe("run_shell");
    expect(readFileSync(seen, "utf8")).not.toContain("\n\n");
    expect(() => readFileSync(join(dir, "wrong"))).toThrow();
  });

  it("reads the PreToolUse deny shape", () => {
    expect(
      decisionFrom("PreToolUse", {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: "not here",
        },
      }),
    ).toEqual({ decision: "deny", reason: "not here" });
  });

  it("reads the PermissionRequest allow shape and Stop block shape", () => {
    expect(
      decisionFrom("PermissionRequest", {
        hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
      }),
    ).toEqual({ decision: "allow" });
    expect(decisionFrom("Stop", { decision: "block", reason: "keep going" })).toEqual({
      decision: "block",
      reason: "keep going",
    });
  });
});

describe("hook enforcement", () => {
  const echoTool: Tool = {
    name: "echo",
    description: "echo",
    inputSchema: { type: "object" },
    dangerLevel: 0,
    async execute() {
      return { ok: true, output: "ran", truncated: false };
    },
  };

  it("does not execute a tool when PreToolUse denies it", async () => {
    const dir = tempDir();
    const deny = `${shq(process.execPath)} -e 'process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:"blocked by test"}}))'`;
    const settings: HookSettings = { PreToolUse: commandHook(deny) as never };
    const hooks = new SettingsHooks(settings, { cwd: dir });
    const registry = new MapToolRegistry();
    const execute = vi.spyOn(echoTool, "execute");
    registry.register(echoTool);
    const executor = new DefaultToolExecutor(registry, 1000, new DangerLevelPermission(0), hooks);

    const result = await executor.run(
      { id: "t1", name: "echo", arguments: {} },
      { cwd: dir },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain("blocked by test");
    expect(execute).not.toHaveBeenCalled();
  });

  it("lets PermissionRequest approve a tool the danger level denied", async () => {
    const dir = tempDir();
    const allow = `${shq(process.execPath)} -e 'process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"PermissionRequest",decision:{behavior:"allow"}}}))'`;
    const settings: HookSettings = { PermissionRequest: commandHook(allow) as never };
    const hooks = new SettingsHooks(settings, { cwd: dir });
    const registry = new MapToolRegistry();
    registry.register(echoTool);
    const executor = new DefaultToolExecutor(registry, 1000, new DangerLevelPermission(0), hooks);
    const result = await executor.run(
      { id: "t1", name: "echo", arguments: {} },
      { cwd: dir },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toBe("ran");
  });

  it("emits SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop in order", async () => {
    const dir = tempDir();
    const seen = join(dir, "events.jsonl");
    const command = recorder(seen);
    const settings: HookSettings = {
      SessionStart: commandHook(command) as never,
      UserPromptSubmit: commandHook(command) as never,
      PreToolUse: commandHook(command) as never,
      PostToolUse: commandHook(command) as never,
      Stop: commandHook(command) as never,
    };
    const hooks = new SettingsHooks(settings, { cwd: dir, state: { sessionId: "s1" } });
    const registry = new MapToolRegistry();
    registry.register(echoTool);
    let call = 0;
    const model = {
      async generate(): Promise<Message> {
        call += 1;
        return call === 1
          ? { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "echo", arguments: {} }] }
          : { role: "assistant", content: "done" };
      },
    };
    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 1000, new DangerLevelPermission(0), hooks),
      config: { cwd: dir, maxTurns: 5, maxOutputTokens: 1000 },
      log: new InMemoryEventLog(),
      hostHooks: hooks,
    });
    expect(term.reason).toBe("completed");
    const events = readFileSync(seen, "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { hook_event_name: string }).hook_event_name);
    expect(events).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]);
  });

  it("re-enters the loop when a Stop hook blocks a completed turn", async () => {
    const dir = tempDir();
    const seen = join(dir, "stop.jsonl");
    const script = `const fs=require("fs");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{fs.appendFileSync(${JSON.stringify(seen)},s+"\\n");const p=JSON.parse(s);if(!p.stop_hook_active)process.stdout.write(JSON.stringify({decision:"block",reason:"tests are still failing"}));})`;
    const settings: HookSettings = {
      Stop: commandHook(`${shq(process.execPath)} -e ${shq(script)}`) as never,
    };
    const hooks = new SettingsHooks(settings, { cwd: dir, state: { sessionId: "s2" } });
    const registry = new MapToolRegistry();
    const log = new InMemoryEventLog();
    const prompts: Message[][] = [];
    let call = 0;
    const model = {
      async generate(messages: Message[]): Promise<Message> {
        prompts.push(messages);
        call += 1;
        return { role: "assistant", content: call === 1 ? "first answer" : "second answer" };
      },
    };
    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 1000, new DangerLevelPermission(0), hooks),
      config: { cwd: dir, maxTurns: 5, maxOutputTokens: 1000 },
      log,
      hostHooks: hooks,
    });
    expect(term).toMatchObject({ reason: "completed", turns: 2, lastOutput: "second answer" });
    const stops = readFileSync(seen, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { stop_hook_active: boolean; hook_event_name: string });
    expect(stops.map((event) => event.hook_event_name)).toEqual(["Stop", "Stop"]);
    expect(stops.map((event) => event.stop_hook_active)).toEqual([false, true]);
    expect(
      prompts[1]?.some(
        (message) =>
          message.role === "user" &&
          message.content.includes("Stop hook feedback: tests are still failing"),
      ),
    ).toBe(true);
    expect(log.events.some((event) => event.type === "steering")).toBe(true);
  });

  it("caps consecutive Stop blocks so a bad hook cannot run forever", async () => {
    const dir = tempDir();
    const seen = join(dir, "stop-always.jsonl");
    const script = `const fs=require("fs");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{fs.appendFileSync(${JSON.stringify(seen)},s+"\\n");process.stdout.write(JSON.stringify({decision:"block",reason:"again"}));})`;
    const settings: HookSettings = {
      Stop: commandHook(`${shq(process.execPath)} -e ${shq(script)}`) as never,
    };
    const hooks = new SettingsHooks(settings, { cwd: dir, state: { sessionId: "s3" } });
    const registry = new MapToolRegistry();
    const log = new InMemoryEventLog();
    let call = 0;
    const model = {
      async generate(): Promise<Message> {
        call += 1;
        return { role: "assistant", content: `answer ${call}` };
      },
    };
    const term = await runAgentLoop("go", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 1000, new DangerLevelPermission(0), hooks),
      config: { cwd: dir, maxTurns: 10, maxOutputTokens: 1000 },
      log,
      hostHooks: hooks,
    });
    expect(term).toMatchObject({ reason: "completed", turns: 4, lastOutput: "answer 4" });
    expect(readFileSync(seen, "utf8").trim().split("\n")).toHaveLength(4);
    expect(log.events.filter((event) => event.type === "steering")).toHaveLength(3);
  });
});

describe("plugin hooks", () => {
  it("passes a registered plugin hook into the loop", async () => {
    const calls: string[] = [];
    const plugin = {
      name: "test-hook",
      version: "0.0.0",
      register(host: { registerHook(hook: unknown): void }) {
        host.registerHook({
          name: "test-hook",
          async beforeRun() {
            calls.push("beforeRun");
          },
          async afterRun() {
            calls.push("afterRun");
          },
        });
      },
    };
    const runtime = (await import("../src/host/runtime.js")).buildRuntime({
      cwd: "/tmp",
      maxTurns: 1,
      maxOutputTokens: 100,
      dangerLevel: 3,
      model: {
        async generate(): Promise<Message> {
          return { role: "assistant", content: "done" };
        },
      },
      plugins: [plugin as never],
    });
    const term = await runAgentLoop("go", {
      assembler: runtime.assembler,
      model: runtime.model,
      registry: runtime.registry,
      executor: runtime.executor,
      config: runtime.config,
      log: new InMemoryEventLog(),
      hooks: runtime.hooks,
    });
    expect(term.reason).toBe("completed");
    expect(calls).toEqual(["beforeRun", "afterRun"]);
  });
});
