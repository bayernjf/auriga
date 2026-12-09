import { describe, expect, it } from "vitest";
import { MapPluginHost } from "../src/plugin/host.js";
import { registerPlugins } from "../src/plugin/load.js";
import { runAfterRun, runAfterTurn, runBeforeRun, runBeforeTurn } from "../src/plugin/hooks.js";
import type { Hook, Plugin, RunContext, TurnContext } from "../src/plugin/types.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { FullReplayAssembler } from "../src/session.js";
import { MockAdapter } from "../src/model/mock.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { builtinToolsPlugin } from "../src/plugins/builtin-tools.js";
import type { Tool } from "../src/types.js";

const noopTool: Tool = {
  name: "noop",
  description: "no-op",
  inputSchema: { type: "object", properties: {} },
  async execute() {
    return { ok: true, output: "ok", truncated: false };
  },
};

describe("MapPluginHost", () => {
  it("registers tools into the registry and collects hooks", () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    host.registerTool(noopTool);
    host.registerHook({ name: "h" });
    expect(registry.get("noop")).toBe(noopTool);
    expect(host.hooks()).toHaveLength(1);
    expect(host.hooks()[0]?.name).toBe("h");
  });
});

describe("registerPlugins", () => {
  it("registers the built-in tool plugin with no failures", () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const failures = registerPlugins([builtinToolsPlugin], host);
    expect(failures).toEqual([]);
    expect(registry.list()).toHaveLength(13);
    expect(registry.get("read_dir")).toBeDefined();
    expect(registry.get("read_file")).toBeDefined();
    expect(registry.get("search_files")).toBeDefined();
    expect(registry.get("write_file")).toBeDefined();
    expect(registry.get("edit_file")).toBeDefined();
    expect(registry.get("run_shell")).toBeDefined();
    expect(registry.get("read_csv")).toBeDefined();
    expect(registry.get("query_sqlite")).toBeDefined();
    expect(registry.get("http_fetch")).toBeDefined();
    expect(registry.get("read_xlsx")).toBeDefined();
    expect(registry.get("read_pdf")).toBeDefined();
    expect(registry.get("read_docx")).toBeDefined();
    expect(registry.get("read_pptx")).toBeDefined();
  });

  it("isolates a throwing plugin and keeps the others (fail-closed)", () => {
    const registry = new MapToolRegistry();
    const host = new MapPluginHost(registry);
    const bad: Plugin = {
      name: "bad",
      version: "1",
      register() {
        throw new Error("boom");
      },
    };
    const good: Plugin = {
      name: "good",
      version: "1",
      register(h) {
        h.registerTool(noopTool);
      },
    };
    const failures = registerPlugins([bad, good], host);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.name).toBe("bad");
    expect(registry.get("noop")).toBe(noopTool);
  });
});

describe("hook runners", () => {
  it("runs hooks in registration order and skips absent methods", async () => {
    const calls: string[] = [];
    const h1: Hook = {
      name: "h1",
      async beforeRun() {
        calls.push("h1.beforeRun");
      },
      async afterRun() {
        calls.push("h1.afterRun");
      },
      async beforeTurn() {
        calls.push("h1.beforeTurn");
      },
      async afterTurn() {
        calls.push("h1.afterTurn");
      },
    };
    const h2: Hook = {
      name: "h2",
      async beforeRun() {
        calls.push("h2.beforeRun");
      },
    };
    const runCtx: RunContext = { config: { cwd: "/tmp", maxTurns: 1, maxOutputTokens: 8 } };
    const turnCtx: TurnContext = { turns: 1, messages: [] };
    await runBeforeRun([h1, h2], runCtx);
    await runAfterRun([h1, h2], runCtx, { reason: "completed", turns: 1, lastOutput: "" });
    await runBeforeTurn([h1, h2], turnCtx);
    await runAfterTurn([h1, h2], turnCtx);
    expect(calls).toEqual(["h1.beforeRun", "h2.beforeRun", "h1.afterRun", "h1.beforeTurn", "h1.afterTurn"]);
  });
});

describe("runAgentLoop hooks", () => {
  it("invokes beforeRun/afterRun/beforeTurn/afterTurn around the loop", async () => {
    const events: string[] = [];
    const hook: Hook = {
      name: "trace",
      async beforeRun() {
        events.push("beforeRun");
      },
      async afterRun(_ctx, term) {
        events.push(`afterRun:${term.reason}`);
      },
      async beforeTurn(ctx) {
        events.push(`beforeTurn:${ctx.turns}`);
      },
      async afterTurn(ctx) {
        events.push(`afterTurn:${ctx.turns}`);
      },
    };
    const registry = new MapToolRegistry();
    registry.register(noopTool);
    const model = new MockAdapter([
      { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
      { role: "assistant", content: "Done." },
    ]);
    const t = await runAgentLoop("do x", {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 },
      hooks: [hook],
    });
    expect(t.reason).toBe("completed");
    expect(events).toEqual([
      "beforeRun",
      "beforeTurn:1",
      "afterTurn:1",
      "beforeTurn:2",
      "afterTurn:2",
      "afterRun:completed",
    ]);
  });
});
