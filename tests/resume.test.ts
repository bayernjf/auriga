import { describe, it, expect } from "vitest";
import { resumeAgentLoop } from "../src/loop/loop.js";
import type { LoopDeps } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MockAdapter } from "../src/model/mock.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import type { Tool } from "../src/types.js";

describe("resumeAgentLoop", () => {
  it("reconciles an unsettled effect then continues", async () => {
    let executed = 0;
    const tool: Tool = {
      name: "noop",
      description: "no-op",
      inputSchema: { type: "object", properties: {} },
      async execute() {
        executed += 1;
        return { ok: true, output: "ok", truncated: false };
      },
    };
    const registry = new MapToolRegistry();
    registry.register(tool);

    // Interrupted log: goal + assistant(tool call) + intent, but no settle.
    const log = new InMemoryEventLog();
    log.append({ type: "goal", message: { role: "user", content: "do x" } });
    log.append({
      type: "assistant",
      message: { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
    });
    log.append({ type: "tool_intent", call: { id: "c", name: "noop", arguments: {} }, effectId: "e1" });

    const deps: LoopDeps = {
      assembler: new FullReplayAssembler(),
      model: new MockAdapter([{ role: "assistant", content: "Done." }]),
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 },
      log,
    };

    const t = await resumeAgentLoop(deps);
    expect(t.reason).toBe("completed");
    expect(executed).toBe(1);
    expect(log.pendingEffects()).toEqual([]);
    expect(t.turns).toBe(2);
  });

  it("records tool_error for an unsettled effect with a disallowed tool", async () => {
    const registry = new MapToolRegistry(); // empty: noop not allowed
    const log = new InMemoryEventLog();
    log.append({ type: "goal", message: { role: "user", content: "do x" } });
    log.append({
      type: "assistant",
      message: { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
    });
    log.append({ type: "tool_intent", call: { id: "c", name: "noop", arguments: {} }, effectId: "e1" });

    const deps: LoopDeps = {
      assembler: new FullReplayAssembler(),
      model: new MockAdapter([{ role: "assistant", content: "Done." }]),
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd: "/tmp", maxTurns: 50, maxOutputTokens: 8000 },
      log,
    };

    const t = await resumeAgentLoop(deps);
    expect(t.reason).toBe("completed");
    expect(log.pendingEffects()).toEqual([]);
    const errors = log.events.filter((e) => e.type === "tool_error");
    expect(errors).toHaveLength(1);
  });
});
