import { afterEach, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { SessionStore } from "../src/host/session/store.js";
import { resumeAgentLoop, runAgentLoop, type LoopDeps } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message, Tool } from "../src/types.js";
import { makeTempDir } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-session-resume-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Records what the loop sent, so a test can see the conversation it built. */
class RecordingModel implements ModelAdapter {
  readonly requests: Message[][] = [];
  private replies: Message[];

  constructor(replies: Message[]) {
    this.replies = [...replies];
  }

  async generate(messages: Message[]): Promise<Message> {
    this.requests.push(messages.map((message) => ({ ...message })));
    return this.replies.shift() ?? { role: "assistant", content: "done" };
  }
}

function deps(model: ModelAdapter, cwd: string, log: LoopDeps["log"], registry = new MapToolRegistry()): LoopDeps {
  return {
    assembler: new FullReplayAssembler(),
    model,
    registry,
    executor: new DefaultToolExecutor(registry, 8000),
    config: { cwd, maxTurns: 50, maxOutputTokens: 8000 },
    ...(log ? { log } : {}),
  };
}

function conversation(messages: Message[]): string[] {
  return messages.filter((message) => message.role !== "system").map((message) => `${message.role}:${message.content}`);
}

describe("continuing a stored session", () => {
  it("sends the first round's messages with the new goal", async () => {
    const cwd = tempDir();
    const store = new SessionStore({ cwd, root: tempDir() });
    const created = store.create();

    const first = new RecordingModel([{ role: "assistant", content: "first answer" }]);
    await runAgentLoop("first goal", deps(first, cwd, created.log));

    const second = new RecordingModel([{ role: "assistant", content: "second answer" }]);
    const term = await resumeAgentLoop(deps(second, cwd, store.load(created.id)), "second goal");

    expect(term.reason).toBe("completed");
    expect(conversation(second.requests[0]!)).toEqual([
      "user:first goal",
      "assistant:first answer",
      "user:second goal",
    ]);

    const goals = store.load(created.id).events.filter((event) => event.type === "goal");
    expect(goals).toHaveLength(2);
  });

  it("settles an unfinished tool call before the new goal", async () => {
    const cwd = tempDir();
    const store = new SessionStore({ cwd, root: tempDir() });
    const created = store.create();
    // An interrupted session: the intent was recorded, the effect never settled.
    created.log.append({ type: "goal", message: { role: "user", content: "do x" } });
    created.log.append({
      type: "assistant",
      message: { role: "assistant", content: "trying", toolCalls: [{ id: "c", name: "noop", arguments: {} }] },
    });
    created.log.append({
      type: "tool_intent",
      call: { id: "c", name: "noop", arguments: {} },
      effectId: "e1",
    });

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

    const model = new RecordingModel([{ role: "assistant", content: "after resume" }]);
    await resumeAgentLoop(deps(model, cwd, store.load(created.id), registry), "second goal");

    expect(executed).toBe(1);
    const events = store.load(created.id).events.map((event) => event.type);
    expect(events).toContain("tool_settled");
    // The model sees the settled result first, then the new goal.
    expect(model.requests[0]!.filter((message) => message.role !== "system").map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
  });

  it("still resumes without a goal", async () => {
    const cwd = tempDir();
    const store = new SessionStore({ cwd, root: tempDir() });
    const created = store.create();
    created.log.append({ type: "goal", message: { role: "user", content: "only goal" } });

    const model = new RecordingModel([{ role: "assistant", content: "carried on" }]);
    await resumeAgentLoop(deps(model, cwd, store.load(created.id)));

    expect(conversation(model.requests[0]!)).toEqual(["user:only goal"]);
    expect(store.load(created.id).events.filter((event) => event.type === "goal")).toHaveLength(1);
  });
});
