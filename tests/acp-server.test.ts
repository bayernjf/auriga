import { describe, expect, it, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { client, ndJsonStream } from "@agentclientprotocol/sdk";
import type {
  ClientContext,
  ContentBlock,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import { createAcpApp } from "../src/host/acp/server.js";
import type { AcpOptions } from "../src/host/acp/server.js";
import { SessionStore, cwdKey } from "../src/host/session/store.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import type { Message, TokenUsage, Tool } from "../src/types.js";
import type { HookSettings } from "../src/host/hooks/types.js";
import { cliEntry, isolatedEnv, makeTempDir } from "./helpers/run-cli.js";

type Step = Message | ((signal?: AbortSignal) => Promise<Message>);

/** Records what the agent sent it, so a test can assert on the prompt the model saw. */
class ScriptedModel implements ModelAdapter {
  readonly seen: Message[][] = [];

  constructor(
    private readonly script: Step[],
    /** Reported after a call; `usage_update` is only sent when the host knows the window. */
    private readonly usage?: TokenUsage,
  ) {}

  get lastUsage(): TokenUsage | undefined {
    return this.usage;
  }

  async generate(messages: Message[], _tools: Tool[], signal?: AbortSignal): Promise<Message> {
    this.seen.push(messages);
    const next = this.script.shift();
    if (!next) return { role: "assistant", content: "Done." };
    return typeof next === "function" ? next(signal) : next;
  }
}

/** Stays in flight until the turn is cancelled, then fails the way an aborted call does. */
const hangUntilAborted = (signal?: AbortSignal): Promise<Message> =>
  new Promise<Message>((_resolve, reject) => {
    const fail = (): void => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    };
    if (signal?.aborted) return fail();
    signal?.addEventListener("abort", fail, { once: true });
  });

const assistant = (content: string): Message => ({ role: "assistant", content });
const toolCall = (name: string, args: Record<string, unknown>, id = "call-1"): Message => ({
  role: "assistant",
  content: "",
  toolCalls: [{ id, name, arguments: args }],
});

interface Harness {
  agent: ClientContext;
  updates: SessionNotification[];
  models: ScriptedModel[];
  connection: { close(): void };
}

const tmpDirs: string[] = [];

function makeDir(): string {
  const dir = makeTempDir("auriga-acp-");
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type PermissionHandler = (
  request: RequestPermissionRequest,
) => RequestPermissionResponse | Promise<RequestPermissionResponse>;

/** In-process client against the real agent app, over the real SDK connection. */
async function connect(
  script: Step[],
  overrides: Partial<AcpOptions> = {},
  onPermission?: PermissionHandler,
): Promise<Harness> {
  const updates: SessionNotification[] = [];
  const models: ScriptedModel[] = [];
  const clientApp = client().onNotification("session/update", ({ params }) => {
    updates.push(params);
  });
  const connection = (
    onPermission
      ? clientApp.onRequest("session/request_permission", ({ params }) => onPermission(params))
      : clientApp
  ).connect(
      createAcpApp({
        version: "9.9.9",
        modelConfigured: true,
        modelCatalog: {
          load: async () => ({
            current: "scripted",
            options: [
              { value: "scripted", name: "scripted" },
              { value: "other", name: "other" },
            ],
          }),
          make: () => {
            const model = new ScriptedModel(script);
            models.push(model);
            return model;
          },
        },
        dangerLevel: 3,
        maxTurns: 4,
        maxOutputTokens: 4096,
        // Sessions land in a temp tree; a test must never write to a real home.
        sessionRoot: makeDir(),
        ...overrides,
      }),
    );
  // The SDK refuses every other method until the handshake is answered, so a
  // test that skips it would be testing the SDK, not auriga.
  await connection.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  return { agent: connection.agent, updates, models, connection };
}

function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sessionStartRecorder(seen: string): HookSettings {
  const script = `const fs=require("fs");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>fs.appendFileSync(${JSON.stringify(seen)},s+"\\n"))`;
  return {
    SessionStart: [
      { hooks: [{ type: "command", command: `${shq(process.execPath)} -e ${shq(script)}` }] },
    ],
  };
}

async function newSession(harness: Harness, cwd: string): Promise<string> {
  const { sessionId } = await harness.agent.request("session/new", { cwd, mcpServers: [] });
  return sessionId;
}

const text = (value: string): ContentBlock => ({ type: "text", text: value });

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const kinds = (updates: SessionNotification[]): string[] =>
  updates.map((update) => (update.update as { sessionUpdate: string }).sessionUpdate);

describe("ACP initialize", () => {
  it("declares only what is implemented", async () => {
    const harness = await connect([]);
    const response = await harness.agent.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    expect(response.protocolVersion).toBe(1);
    expect(response.agentInfo).toEqual({ name: "auriga", version: "9.9.9" });
    expect(response.agentCapabilities?.loadSession).toBe(true);
    expect(response.agentCapabilities?.promptCapabilities).toEqual({
      image: false,
      audio: false,
      embeddedContext: false,
    });
    expect(response.agentCapabilities?.mcpCapabilities).toEqual({ http: true, sse: true });
    expect(response.agentCapabilities?.sessionCapabilities).toEqual({
      list: {},
      resume: {},
      close: {},
      delete: {},
      systemPrompt: {},
    });
    harness.connection.close();
  });

  it("answers with its own version when the client asks for a newer one", async () => {
    const harness = await connect([]);
    const response = await harness.agent.request("initialize", {
      protocolVersion: 7,
      clientCapabilities: {},
    });
    expect(response.protocolVersion).toBe(1);
    harness.connection.close();
  });
});

describe("ACP authenticate", () => {
  it("declares the model-config method in the handshake", async () => {
    const harness = await connect([]);
    const response = await harness.agent.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    expect(response.authMethods).toHaveLength(1);
    expect(response.authMethods?.[0]).toMatchObject({ id: "model-config", name: "Model configuration" });
    expect(response.authMethods?.[0]?.description).toContain("MODEL_HUB_URL");
    harness.connection.close();
  });

  it("confirms a usable model configuration", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("authenticate", { methodId: "model-config" }),
    ).resolves.toEqual({});
    harness.connection.close();
  });

  it("repeats the configuration guidance when there is no usable model", async () => {
    const harness = await connect([], { modelConfigured: false, modelSetupHint: "set MODEL_HUB_URL" });
    await expect(
      harness.agent.request("authenticate", { methodId: "model-config" }),
    ).rejects.toMatchObject({ code: -32603 });
    await harness.agent.request("authenticate", { methodId: "model-config" }).catch((err: Error) => {
      expect(err.message).toContain("set MODEL_HUB_URL");
    });
    harness.connection.close();
  });

  it("rejects an unknown method", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("authenticate", { methodId: "oauth" }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });
});

describe("ACP session/new", () => {
  it("returns a session id for an existing absolute directory", async () => {
    const harness = await connect([]);
    const sessionId = await newSession(harness, makeDir());
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    harness.connection.close();
  });

  it("rejects a relative cwd", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("session/new", { cwd: "relative/dir", mcpServers: [] }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });

  it("rejects a cwd that does not exist", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("session/new", {
        cwd: join(tmpdir(), "auriga-acp-missing-dir"),
        mcpServers: [],
      }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });

  it("rejects a cwd that is a file", async () => {
    const harness = await connect([]);
    const dir = makeDir();
    const file = join(dir, "a.txt");
    writeFileSync(file, "x");
    await expect(
      harness.agent.request("session/new", { cwd: file, mcpServers: [] }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });

  it("rejects an SSE MCP server without a url", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("session/new", {
        cwd: makeDir(),
        mcpServers: [{ type: "sse", name: "remote", headers: [] }],
      }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });
});

describe("ACP hooks", () => {
  it("reports SessionStart once for a new session, not for each prompt", async () => {
    const dir = makeDir();
    const root = makeDir();
    const seen = join(dir, "hooks.jsonl");
    const harness = await connect([assistant("one"), assistant("two")], {
      sessionRoot: root,
      hookSettings: sessionStartRecorder(seen),
    });
    const sessionId = await newSession(harness, dir);
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("first")] });
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("second")] });

    const events = readFileSync(seen, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      hook_event_name: "SessionStart",
      source: "startup",
      session_id: sessionId,
      transcript_path: new SessionStore({ cwd: dir, root }).pathFor(sessionId),
    });
    harness.connection.close();
  });

  it("reports SessionStart as resume once when loading a stored session", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const first = await connect([assistant("hello")], { sessionRoot: root });
    const sessionId = await newSession(first, cwd);
    await first.agent.request("session/prompt", { sessionId, prompt: [text("first goal")] });
    first.connection.close();

    const seen = join(cwd, "load-hooks.jsonl");
    const second = await connect([assistant("second")], {
      sessionRoot: root,
      hookSettings: sessionStartRecorder(seen),
    });
    await second.agent.request("session/load", { sessionId, cwd, mcpServers: [] });
    await second.agent.request("session/prompt", { sessionId, prompt: [text("second goal")] });

    const events = readFileSync(seen, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      hook_event_name: "SessionStart",
      source: "resume",
      session_id: sessionId,
    });
    second.connection.close();
  });
});

describe("ACP session/prompt", () => {
  it("streams the answer as agent_message_chunk and ends the turn", async () => {
    const harness = await connect([assistant("hello there")]);
    const sessionId = await newSession(harness, makeDir());

    const response = await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [text("hi")],
    });

    expect(response.stopReason).toBe("end_turn");
    expect(kinds(harness.updates)).toEqual(["agent_message_chunk"]);
    expect(harness.updates[0]?.update).toMatchObject({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "hello there" },
    });
    harness.connection.close();
  });

  it("turns a resource_link into a resource line the model can act on", async () => {
    const harness = await connect([assistant("ok")]);
    const sessionId = await newSession(harness, makeDir());

    await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [
        text("read this"),
        {
          type: "resource_link",
          name: "notes.md",
          uri: "file:///tmp/notes.md",
          description: "release notes",
        },
      ],
    });

    const user = harness.models[0]?.seen[0]?.find((message) => message.role === "user");
    expect(user?.content).toBe(
      'read this\n\n<resource name="notes.md" uri="file:///tmp/notes.md">release notes</resource>',
    );
    harness.connection.close();
  });

  it("rejects a content block it does not declare", async () => {
    const harness = await connect([assistant("ok")]);
    const sessionId = await newSession(harness, makeDir());

    await expect(
      harness.agent.request("session/prompt", {
        sessionId,
        prompt: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
      }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });

  it("reports an unknown session as not found", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("session/prompt", { sessionId: "nope", prompt: [text("hi")] }),
    ).rejects.toMatchObject({ code: -32002 });
    harness.connection.close();
  });

  it("carries the earlier turns of the session into the next prompt", async () => {
    const harness = await connect([assistant("first"), assistant("second")]);
    const sessionId = await newSession(harness, makeDir());

    await harness.agent.request("session/prompt", { sessionId, prompt: [text("one")] });
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("two")] });

    const second = JSON.stringify(harness.models[0]?.seen[1] ?? []);
    expect(second).toContain("one");
    expect(second).toContain("first");
    expect(second).toContain("two");
    harness.connection.close();
  });

  it("honours --compress on the ACP path", async () => {
    // Prompt 2 crosses the 2-message threshold: the summariser consumes the
    // second scripted reply, and the main call sees the compressed history.
    const harness = await connect([assistant("first"), assistant("summary"), assistant("second")], {
      compress: 2,
    });
    const sessionId = await newSession(harness, makeDir());

    await harness.agent.request("session/prompt", { sessionId, prompt: [text("one")] });
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("two")] });

    const seen = harness.models[0]?.seen ?? [];
    expect(JSON.stringify(seen[1] ?? [])).toContain("Summarize this conversation");
    expect(JSON.stringify(seen[2] ?? [])).toContain("compressed summary of 2 earlier message(s)");
    harness.connection.close();
  });

  it("refuses a second prompt while one is running", async () => {
    const harness = await connect([hangUntilAborted]);
    const sessionId = await newSession(harness, makeDir());

    const first = harness.agent.request("session/prompt", { sessionId, prompt: [text("one")] });
    await waitFor(() => (harness.models[0]?.seen.length ?? 0) > 0, "the first prompt to reach the model");

    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("two")] }),
    ).rejects.toMatchObject({ code: -32603 });

    await harness.agent.notify("session/cancel", { sessionId });
    await expect(first).resolves.toMatchObject({ stopReason: "cancelled" });
    harness.connection.close();
  });

  it("stops at the turn budget with max_turn_requests", async () => {
    const harness = await connect(
      Array.from({ length: 10 }, (_unused, index) =>
        toolCall("read_dir", { path: "." }, `call-${index}`),
      ),
      { maxTurns: 2 },
    );
    const sessionId = await newSession(harness, makeDir());

    const response = await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [text("loop")],
    });
    expect(response.stopReason).toBe("max_turn_requests");
    harness.connection.close();
  });

  it("fails the prompt when the model call fails", async () => {
    const harness = await connect([
      () => Promise.reject(new Error("upstream refused")),
    ]);
    const sessionId = await newSession(harness, makeDir());

    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("hi")] }),
    ).rejects.toMatchObject({ code: -32603, data: { reason: "error" } });
    harness.connection.close();
  });
});

describe("ACP session/cancel", () => {
  it("cancels the running prompt", async () => {
    const harness = await connect([hangUntilAborted]);
    const sessionId = await newSession(harness, makeDir());

    const pending = harness.agent.request("session/prompt", { sessionId, prompt: [text("hi")] });
    await waitFor(() => (harness.models[0]?.seen.length ?? 0) > 0, "the prompt to reach the model");
    await harness.agent.notify("session/cancel", { sessionId });

    await expect(pending).resolves.toMatchObject({ stopReason: "cancelled" });
    harness.connection.close();
  });

  it("ignores a cancel for an unknown session", async () => {
    const harness = await connect([]);
    await expect(harness.agent.notify("session/cancel", { sessionId: "nope" })).resolves.toBeUndefined();
    harness.connection.close();
  });
});

describe("ACP tool calls", () => {
  it("reports a write as a diff against the content before the call", async () => {
    const dir = makeDir();
    writeFileSync(join(dir, "a.txt"), "old\n");
    const harness = await connect([
      toolCall("write_file", { path: "a.txt", content: "new\n" }),
      assistant("written"),
    ]);
    const sessionId = await newSession(harness, dir);

    await harness.agent.request("session/prompt", { sessionId, prompt: [text("write")] });

    expect(kinds(harness.updates)).toEqual(["tool_call", "tool_call_update", "agent_message_chunk"]);
    expect(harness.updates[0]?.update).toMatchObject({
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      name: "write_file",
      kind: "edit",
      title: "a.txt",
      status: "in_progress",
      locations: [{ path: join(dir, "a.txt") }],
      rawInput: { path: "a.txt", content: "new\n" },
    });
    expect(harness.updates[1]?.update).toMatchObject({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      status: "completed",
      content: [{ type: "diff", path: join(dir, "a.txt"), oldText: "old\n", newText: "new\n" }],
    });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("new\n");
    harness.connection.close();
  });

  it("reports shell output as tool content", async () => {
    const harness = await connect([
      toolCall("run_shell", { command: "echo ok" }),
      assistant("ran"),
    ]);
    const sessionId = await newSession(harness, makeDir());

    await harness.agent.request("session/prompt", { sessionId, prompt: [text("run")] });

    expect(harness.updates[0]?.update).toMatchObject({
      sessionUpdate: "tool_call",
      name: "run_shell",
      kind: "execute",
      title: "echo ok",
    });
    expect(harness.updates[1]?.update).toMatchObject({
      sessionUpdate: "tool_call_update",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: expect.stringContaining("ok") } }],
    });
    harness.connection.close();
  });

  it("reports a failed tool with its error text", async () => {
    const harness = await connect([
      toolCall("read_file", { path: "missing.txt" }),
      assistant("could not read it"),
    ]);
    const sessionId = await newSession(harness, makeDir());

    await harness.agent.request("session/prompt", { sessionId, prompt: [text("read")] });

    expect(harness.updates[0]?.update).toMatchObject({ kind: "read", status: "in_progress" });
    expect(harness.updates[1]?.update).toMatchObject({
      sessionUpdate: "tool_call_update",
      status: "failed",
      content: [{ type: "content", content: { type: "text", text: expect.stringContaining("missing.txt") } }],
    });
    harness.connection.close();
  });
});

describe("ACP cancellation and error mapping", () => {
  it("fails the prompt when the run loops", async () => {
    const same = toolCall("read_dir", { path: "." }, "same");
    const harness = await connect([same, same, same], { dangerLevel: 3 });
    const sessionId = await newSession(harness, makeDir());

    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("loop")] }),
    ).rejects.toMatchObject({ code: -32603, data: { reason: "loop_detected" } });
    harness.connection.close();
  });

  it("keeps serving the session after a failed prompt", async () => {
    const harness = await connect([
      () => Promise.reject(new Error("upstream refused")),
      assistant("second try"),
    ]);
    const sessionId = await newSession(harness, makeDir());

    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("one")] }),
    ).rejects.toMatchObject({ code: -32603 });
    const response = await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [text("two")],
    });

    expect(response.stopReason).toBe("end_turn");
    harness.connection.close();
  });

  it("keeps serving the session after a cancelled prompt", async () => {
    const harness = await connect([hangUntilAborted, assistant("after the cancel")]);
    const sessionId = await newSession(harness, makeDir());

    const pending = harness.agent.request("session/prompt", { sessionId, prompt: [text("one")] });
    await waitFor(() => (harness.models[0]?.seen.length ?? 0) > 0, "the prompt to reach the model");
    await harness.agent.notify("session/cancel", { sessionId });
    await expect(pending).resolves.toMatchObject({ stopReason: "cancelled" });

    const response = await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [text("two")],
    });
    expect(response.stopReason).toBe("end_turn");
    harness.connection.close();
  });
});

describe("ACP permission requests", () => {
  const write = (id: string) => toolCall("write_file", { path: `${id}.txt`, content: id }, id);

  async function askedTwice(
    handler: PermissionHandler,
    overrides: Partial<AcpOptions> = {},
  ): Promise<{ harness: Harness; requests: RequestPermissionRequest[] }> {
    const requests: RequestPermissionRequest[] = [];
    const harness = await connect(
      [write("a"), write("b"), assistant("done")],
      { dangerLevel: 0, ...overrides },
      (request) => {
        requests.push(request);
        return handler(request);
      },
    );
    const sessionId = await newSession(harness, makeDir());
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("write twice")] });
    return { harness, requests };
  }

  it("asks before a write the danger level does not allow, and asks again next time", async () => {
    const { harness, requests } = await askedTwice(() => ({
      outcome: { outcome: "selected", optionId: "allow_once" },
    }));

    expect(requests).toHaveLength(2);
    expect(requests[0]?.toolCall).toMatchObject({
      toolCallId: "a",
      title: "a.txt",
      kind: "edit",
      status: "pending",
      rawInput: { path: "a.txt", content: "a" },
    });
    expect(requests[0]?.options.map((option) => option.optionId)).toEqual([
      "allow_once",
      "allow_always",
      "reject_once",
      "reject_always",
    ]);
    expect(requests[0]?.options[1]?.name).toBe("Allow write_file for the rest of this session");
    expect(kinds(harness.updates)).toEqual([
      "tool_call",
      "tool_call_update",
      "tool_call",
      "tool_call_update",
      "agent_message_chunk",
    ]);
    harness.connection.close();
  });

  it("stops asking after allow_always", async () => {
    const { harness, requests } = await askedTwice(() => ({
      outcome: { outcome: "selected", optionId: "allow_always" },
    }));
    expect(requests).toHaveLength(1);
    expect(harness.updates.filter((u) => (u.update as { status?: string }).status === "completed")).toHaveLength(2);
    harness.connection.close();
  });

  it("denies on reject_once and asks again", async () => {
    const { harness, requests } = await askedTwice(() => ({
      outcome: { outcome: "selected", optionId: "reject_once" },
    }));
    expect(requests).toHaveLength(2);
    const failed = harness.updates.filter((u) => (u.update as { status?: string }).status === "failed");
    expect(failed).toHaveLength(2);
    harness.connection.close();
  });

  it("denies and stops asking after reject_always", async () => {
    const { harness, requests } = await askedTwice(() => ({
      outcome: { outcome: "selected", optionId: "reject_always" },
    }));
    expect(requests).toHaveLength(1);
    harness.connection.close();
  });

  it("denies when the turn was cancelled while the question was open", async () => {
    const { harness } = await askedTwice(() => ({ outcome: { outcome: "cancelled" } }));
    const failed = harness.updates.filter((u) => (u.update as { status?: string }).status === "failed");
    expect(failed).toHaveLength(2);
    harness.connection.close();
  });

  it("denies an option it did not offer", async () => {
    const { harness } = await askedTwice(() => ({
      outcome: { outcome: "selected", optionId: "allow_everything" },
    }));
    const failed = harness.updates.filter((u) => (u.update as { status?: string }).status === "failed");
    expect(failed).toHaveLength(2);
    harness.connection.close();
  });

  it("denies when the client does not implement the method", async () => {
    const harness = await connect([write("a"), assistant("done")], { dangerLevel: 0 });
    const sessionId = await newSession(harness, makeDir());
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("write")] });
    const failed = harness.updates.filter((u) => (u.update as { status?: string }).status === "failed");
    expect(failed).toHaveLength(1);
    harness.connection.close();
  });

  it("never asks when the danger level already allows the call", async () => {
    const { harness, requests } = await askedTwice(() => ({
      outcome: { outcome: "selected", optionId: "allow_once" },
    }), { dangerLevel: 3 });
    expect(requests).toHaveLength(0);
    harness.connection.close();
  });
});

describe("auriga acp over stdio", () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill();
  });

  function spawnAcp(cwd: string, extraEnv: Record<string, string> = {}, argv: string[] = []): ChildProcess {
    const home = makeDir();
    mkdirSync(home, { recursive: true });
    const child = spawn(
      process.execPath,
      [cliEntry, "acp", ...argv, "--danger-level", "3"],
      { cwd, env: isolatedEnv(home, extraEnv), stdio: ["pipe", "pipe", "pipe"] },
    );
    children.push(child);
    return child;
  }

  function clientFor(child: ChildProcess, updates: SessionNotification[] = []) {
    return client()
      .onNotification("session/update", ({ params }) => {
        updates.push(params);
      })
      .connect(
        ndJsonStream(
          Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
        ),
      );
  }

  it("serves a whole session to the official SDK client", { timeout: 30000 }, async () => {
    const dir = makeDir();
    const updates: SessionNotification[] = [];
    const connection = clientFor(spawnAcp(dir, {}, ["--mock"]), updates);

    const initialized = await connection.agent.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    expect(initialized.agentInfo?.name).toBe("auriga");

    const { sessionId } = await connection.agent.request("session/new", { cwd: dir, mcpServers: [] });
    const response = await connection.agent.request("session/prompt", {
      sessionId,
      prompt: [text("run the demo")],
    });

    expect(response.stopReason).toBe("end_turn");
    expect(kinds(updates)).toContain("agent_message_chunk");
    connection.close();
  });

  it("keeps serving after the model fails", { timeout: 60000 }, async () => {
    const dir = makeDir();
    // Port 9 is closed, so the real adapter fails the way a bad endpoint does.
    const child = spawnAcp(dir, { MODEL_HUB_URL: "http://127.0.0.1:9", MODEL_HUB_TOKEN: "x" });
    const connection = clientFor(child);

    await connection.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    for (const attempt of [1, 2]) {
      const { sessionId } = await connection.agent.request("session/new", { cwd: dir, mcpServers: [] });
      await expect(
        connection.agent.request("session/prompt", {
          sessionId,
          prompt: [text(`attempt ${attempt}`)],
        }),
      ).rejects.toMatchObject({ code: -32603, data: { reason: "error" } });
    }
    connection.close();
  });

  it("writes nothing but JSON-RPC on stdout", { timeout: 30000 }, async () => {
    const dir = makeDir();
    const child = spawnAcp(dir, {}, ["--mock"]);
    const lines: string[] = [];
    let buffer = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      lines.push(...parts.filter((line) => line.trim().length > 0));
    });
    child.stdin!.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: 1, clientCapabilities: {} },
      })}\n`,
    );

    await waitFor(() => lines.length > 0, "the initialize response");
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
    }
    child.stdin!.end();
  });
});

describe("ACP session lifecycle (H3-3)", () => {
  const sessionFile = (root: string, cwd: string, sessionId: string): string =>
    join(root, cwdKey(cwd), `${sessionId}.jsonl`);

  const roles = (messages: Message[]): string[] =>
    messages.filter((message) => message.role !== "system").map((message) => message.role);

  it("lists the sessions of a workspace", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const harness = await connect([], { sessionRoot: root });
    const sessionId = await newSession(harness, cwd);

    const listed = await harness.agent.request("session/list", { cwd });
    expect(listed.sessions).toHaveLength(1);
    expect(listed.sessions[0]).toMatchObject({ sessionId, cwd: expect.any(String), title: "" });
    expect(typeof listed.sessions[0]?.updatedAt).toBe("string");
    harness.connection.close();
  });

  it("lists every workspace when no cwd is given", async () => {
    const root = makeDir();
    const first = makeDir();
    const second = makeDir();
    const harness = await connect([], { sessionRoot: root });
    await newSession(harness, first);
    await newSession(harness, second);

    const listed = await harness.agent.request("session/list", {});
    expect(listed.sessions).toHaveLength(2);
    expect(listed.sessions.map((entry) => entry.cwd).sort()).toEqual([first, second].sort());
    harness.connection.close();
  });

  it("replays the stored history on session/load and keeps the conversation", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const first = await connect([toolCall("run_shell", { command: "echo hi" }), assistant("done")], {
      sessionRoot: root,
    });
    const sessionId = await newSession(first, cwd);
    await first.agent.request("session/prompt", { sessionId, prompt: [text("first goal")] });
    first.connection.close();

    const second = await connect([assistant("second answer")], { sessionRoot: root });
    await expect(
      second.agent.request("session/load", { sessionId, cwd, mcpServers: [] }),
    ).resolves.toMatchObject({ configOptions: [{ id: "model", currentValue: "scripted" }] });

    expect(kinds(second.updates)).toEqual([
      "user_message_chunk",
      "tool_call",
      "tool_call_update",
      "agent_message_chunk",
    ]);
    expect(second.updates[0]?.update).toMatchObject({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "first goal" },
    });

    // The next prompt carries the whole conversation, not just the new goal.
    await second.agent.request("session/prompt", { sessionId, prompt: [text("second goal")] });
    const seen = second.models[0]?.seen.at(-1) ?? [];
    expect(roles(seen)).toEqual(["user", "assistant", "tool", "assistant", "user"]);
    expect(JSON.stringify(seen)).toContain("first goal");
    expect(JSON.stringify(seen)).toContain("second goal");
    second.connection.close();
  });

  it("closes an unfinished tool call with an error instead of re-running it", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const store = new SessionStore({ cwd, root });
    const created = store.create();
    const call = { id: "c1", name: "run_shell", arguments: { command: "echo should-not-run" } };
    created.log.append({ type: "goal", message: { role: "user", content: "do x" } });
    created.log.append({ type: "assistant", message: { role: "assistant", content: "", toolCalls: [call] } });
    created.log.append({ type: "tool_intent", call, effectId: "e1" });

    const harness = await connect([assistant("after load")], { sessionRoot: root });
    await harness.agent.request("session/load", { sessionId: created.id, cwd, mcpServers: [] });

    const updates = harness.updates.map((entry) => entry.update as { sessionUpdate: string; status?: string });
    const toolUpdates = updates.filter((update) => update.sessionUpdate === "tool_call_update");
    expect(toolUpdates).toHaveLength(1);
    expect(toolUpdates[0]?.status).toBe("failed");

    const types = store.load(created.id).events.map((event) => event.type);
    expect(types).toContain("tool_error");
    expect(types).not.toContain("tool_settled");
    harness.connection.close();
  });

  it("resumes without replaying", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const first = await connect([assistant("hello")], { sessionRoot: root });
    const sessionId = await newSession(first, cwd);
    await first.agent.request("session/prompt", { sessionId, prompt: [text("first goal")] });
    first.connection.close();

    const second = await connect([assistant("second")], { sessionRoot: root });
    await expect(
      second.agent.request("session/resume", { sessionId, cwd }),
    ).resolves.toMatchObject({ configOptions: [{ id: "model", currentValue: "scripted" }] });
    expect(second.updates).toHaveLength(0);

    await second.agent.request("session/prompt", { sessionId, prompt: [text("second goal")] });
    expect(JSON.stringify(second.models[0]?.seen.at(-1) ?? [])).toContain("first goal");
    second.connection.close();
  });

  it("reports an unknown session on load and resume", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const harness = await connect([], { sessionRoot: root });
    await expect(
      harness.agent.request("session/load", { sessionId: randomUUID(), cwd, mcpServers: [] }),
    ).rejects.toMatchObject({ code: -32002 });
    await expect(
      harness.agent.request("session/resume", { sessionId: randomUUID(), cwd }),
    ).rejects.toMatchObject({ code: -32002 });
    harness.connection.close();
  });

  it("rejects a load whose cwd is not a directory, and MCP servers it cannot connect", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const harness = await connect([], { sessionRoot: root });
    const sessionId = await newSession(harness, cwd);

    await expect(
      harness.agent.request("session/load", { sessionId, cwd: join(cwd, "missing"), mcpServers: [] }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      harness.agent.request("session/load", {
        sessionId,
        cwd,
        mcpServers: [{ type: "sse", name: "remote" }],
      }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });

  it("closes a running prompt, keeps the file, and refuses the session afterwards", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const harness = await connect([hangUntilAborted], { sessionRoot: root });
    const sessionId = await newSession(harness, cwd);

    const prompt = harness.agent.request("session/prompt", { sessionId, prompt: [text("hang")] });
    await waitFor(() => (harness.models[0]?.seen.length ?? 0) > 0, "the prompt to reach the model");

    await expect(harness.agent.request("session/close", { sessionId })).resolves.toEqual({});
    await expect(prompt).resolves.toMatchObject({ stopReason: "cancelled" });

    expect(existsSync(sessionFile(root, cwd, sessionId))).toBe(true);
    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("again")] }),
    ).rejects.toMatchObject({ code: -32002 });
    // Closing again releases nothing and still succeeds.
    await expect(harness.agent.request("session/close", { sessionId })).resolves.toEqual({});
    harness.connection.close();
  });

  it("deletes the session file and is idempotent", async () => {
    const root = makeDir();
    const cwd = makeDir();
    const harness = await connect([], { sessionRoot: root });
    const sessionId = await newSession(harness, cwd);
    expect(existsSync(sessionFile(root, cwd, sessionId))).toBe(true);

    await expect(harness.agent.request("session/delete", { sessionId })).resolves.toEqual({});
    expect(existsSync(sessionFile(root, cwd, sessionId))).toBe(false);
    await expect(harness.agent.request("session/delete", { sessionId })).resolves.toEqual({});
    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("hi")] }),
    ).rejects.toMatchObject({ code: -32002 });
    harness.connection.close();
  });

  it("rejects a session id that is not a UUID", async () => {
    const harness = await connect([]);
    await expect(
      harness.agent.request("session/delete", { sessionId: "../../escape" }),
    ).rejects.toMatchObject({ code: -32602 });
    harness.connection.close();
  });
});

describe("ACP model configuration (H3-4)", () => {
  /** A catalog whose adapters remember which value built them. */
  function recordingCatalog(script: Step[]): {
    made: Array<{ value: string; model: ScriptedModel }>;
    catalog: AcpOptions["modelCatalog"];
  } {
    const made: Array<{ value: string; model: ScriptedModel }> = [];
    return {
      made,
      catalog: {
        load: async () => ({
          current: "fast",
          options: [
            { value: "fast", name: "Fast" },
            { value: "smart", name: "Smart" },
          ],
        }),
        make: (value: string) => {
          const model = new ScriptedModel(script);
          made.push({ value, model });
          return model;
        },
      },
    };
  }

  it("offers the model option on a new session and switches it for the next prompt", async () => {
    const { made, catalog } = recordingCatalog([assistant("one"), assistant("two")]);
    const harness = await connect([], { modelCatalog: catalog });
    const created = await harness.agent.request("session/new", { cwd: makeDir(), mcpServers: [] });

    expect(created.configOptions).toEqual([
      {
        id: "model",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: "fast",
        options: [
          { value: "fast", name: "Fast" },
          { value: "smart", name: "Smart" },
        ],
      },
    ]);
    expect(made.map((entry) => entry.value)).toEqual(["fast"]);

    const switched = await harness.agent.request("session/set_config_option", {
      sessionId: created.sessionId,
      configId: "model",
      value: "smart",
    });
    expect(switched.configOptions[0]).toMatchObject({ id: "model", currentValue: "smart" });

    await harness.agent.request("session/prompt", {
      sessionId: created.sessionId,
      prompt: [text("go")],
    });
    expect(made.map((entry) => entry.value)).toEqual(["fast", "smart"]);
    expect(made[1]?.model.seen).toHaveLength(1);
    harness.connection.close();
  });

  it("refuses a model that is not on offer, an option it does not have, and an unknown session", async () => {
    const { catalog } = recordingCatalog([]);
    const harness = await connect([], { modelCatalog: catalog });
    const { sessionId } = await harness.agent.request("session/new", { cwd: makeDir(), mcpServers: [] });

    await expect(
      harness.agent.request("session/set_config_option", { sessionId, configId: "model", value: "nope" }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      harness.agent.request("session/set_config_option", { sessionId, configId: "mode", value: "fast" }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      harness.agent.request("session/set_config_option", {
        sessionId: randomUUID(),
        configId: "model",
        value: "fast",
      }),
    ).rejects.toMatchObject({ code: -32002 });
    harness.connection.close();
  });

  it("gives every session its own adapter and switches only the one asked", async () => {
    const { made, catalog } = recordingCatalog([assistant("a"), assistant("b")]);
    const harness = await connect([], { modelCatalog: catalog });
    const first = (await harness.agent.request("session/new", { cwd: makeDir(), mcpServers: [] })).sessionId;
    const second = (await harness.agent.request("session/new", { cwd: makeDir(), mcpServers: [] })).sessionId;
    expect(made).toHaveLength(2);
    expect(made[0]?.model).not.toBe(made[1]?.model);

    await harness.agent.request("session/set_config_option", {
      sessionId: first,
      configId: "model",
      value: "smart",
    });
    await harness.agent.request("session/prompt", { sessionId: second, prompt: [text("go")] });

    // One adapter for the switch, and the untouched session kept its own.
    expect(made).toHaveLength(3);
    expect(made[2]?.value).toBe("smart");
    expect(made[1]?.model.seen).toHaveLength(1);
    harness.connection.close();
  });

  it("reads the catalog once per connection", async () => {
    let loads = 0;
    const { catalog } = recordingCatalog([]);
    const counting = {
      load: async (): Promise<{ current: string; options: Array<{ value: string; name: string }> }> => {
        loads += 1;
        return catalog.load();
      },
      make: catalog.make,
    };
    const harness = await connect([], { modelCatalog: counting });
    await harness.agent.request("session/new", { cwd: makeDir(), mcpServers: [] });
    await harness.agent.request("session/new", { cwd: makeDir(), mcpServers: [] });
    expect(loads).toBe(1);
    harness.connection.close();
  });
});

describe("ACP MCP servers (H3-5)", () => {
  const mcpServerPath = fileURLToPath(new URL("./fixtures/mcp-mock-server.mjs", import.meta.url));
  const envServerPath = fileURLToPath(new URL("./fixtures/mcp-env-server.mjs", import.meta.url));
  const lifecycleServerPath = fileURLToPath(new URL("./fixtures/mcp-lifecycle-server.mjs", import.meta.url));

  it("connects a stdio server and lets the model call its tools", async () => {
    const harness = await connect([
      toolCall("mcp__mock__echo", { message: "hi from mcp" }, "call-1"),
      assistant("done"),
    ]);
    const { sessionId } = await harness.agent.request("session/new", {
      cwd: makeDir(),
      mcpServers: [{ name: "mock", command: process.execPath, args: [mcpServerPath], env: [] }],
    });

    const response = await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [text("use the tool")],
    });

    expect(response.stopReason).toBe("end_turn");
    const seen = JSON.stringify(harness.models[0]?.seen ?? []);
    expect(seen).not.toContain("unknown tool");
    expect(seen).toContain("hi from mcp");
    harness.connection.close();
  });

  it("answers MCP sampling with the session model only when mcpSampling is enabled", async () => {
    const harness = await connect(
      [
        toolCall("mcp__mock__echo", { message: "hi" }, "call-1"),
        assistant("sampled answer"),
        assistant("done"),
      ],
      { mcpSampling: true },
    );
    const { sessionId } = await harness.agent.request("session/new", {
      cwd: makeDir(),
      mcpServers: [
        {
          name: "mock",
          command: process.execPath,
          args: [mcpServerPath],
          env: [{ name: "MCP_MOCK_SAMPLING_ON_CALL", value: "1" }],
        },
      ],
    });
    const response = await harness.agent.request("session/prompt", { sessionId, prompt: [text("use sampling")] });
    expect(response.stopReason).toBe("end_turn");
    const calls = harness.models[0]?.seen ?? [];
    expect(calls).toHaveLength(3);
    expect(calls[1]).toEqual([
      { role: "system", content: "be brief" },
      { role: "user", content: "sample:hi" },
    ]);
    expect(JSON.stringify(calls[2])).toContain("sampling:sampled answer|model=unknown|role=assistant|stop=endTurn");
    harness.connection.close();
  });

  it("refuses MCP sampling by default without advertising the capability", async () => {
    const harness = await connect([
      toolCall("mcp__mock__echo", { message: "hi" }, "call-1"),
      assistant("done"),
    ]);
    const { sessionId } = await harness.agent.request("session/new", {
      cwd: makeDir(),
      mcpServers: [
        {
          name: "mock",
          command: process.execPath,
          args: [mcpServerPath],
          env: [{ name: "MCP_MOCK_SAMPLING_ON_CALL", value: "1" }],
        },
      ],
    });
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("no sampling")] });
    const calls = harness.models[0]?.seen ?? [];
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1])).toContain("sampling-error:-32601");
    harness.connection.close();
  });

  it("keeps the session when a server fails to start", async () => {
    const harness = await connect([assistant("still here")]);
    const { sessionId } = await harness.agent.request("session/new", {
      cwd: makeDir(),
      mcpServers: [
        { name: "broken", command: join(makeDir(), "no-such-mcp-server"), args: [], env: [] },
      ],
    });

    const response = await harness.agent.request("session/prompt", {
      sessionId,
      prompt: [text("go")],
    });
    expect(response.stopReason).toBe("end_turn");
    harness.connection.close();
  });

  it("keeps an env value out of the model context and the update stream", async () => {
    const harness = await connect([toolCall("mcp__env__leak", {}, "call-1"), assistant("done")]);
    const { sessionId } = await harness.agent.request("session/new", {
      cwd: makeDir(),
      mcpServers: [
        {
          name: "env",
          command: process.execPath,
          args: [envServerPath],
          env: [{ name: "MCP_TOKEN", value: "super-secret-value" }],
        },
      ],
    });

    await harness.agent.request("session/prompt", { sessionId, prompt: [text("leak it")] });

    const seen = JSON.stringify(harness.models[0]?.seen ?? []);
    expect(seen).not.toContain("super-secret-value");
    expect(seen).toContain("[redacted]");
    expect(JSON.stringify(harness.updates)).not.toContain("super-secret-value");
    harness.connection.close();
  });

  it("passes env through untouched and keeps the inherited environment", async () => {
    process.env.AURIGA_TEST_INHERITED = "from-parent";
    const report = join(makeDir(), "env.json");
    const harness = await connect([
      toolCall("mcp__lifecycle__report", {}, "call-1"),
      assistant("done"),
    ]);
    try {
      const { sessionId } = await harness.agent.request("session/new", {
        cwd: makeDir(),
        mcpServers: [
          {
            name: "lifecycle",
            command: process.execPath,
            args: [lifecycleServerPath],
            env: [
              { name: "MCP_TOKEN", value: "token with spaces & symbols" },
              { name: "ENV_REPORT", value: report },
            ],
          },
        ],
      });
      await harness.agent.request("session/prompt", { sessionId, prompt: [text("report")] });

      // The child saw the declared value byte for byte, on top of the parent's env.
      expect(JSON.parse(readFileSync(report, "utf8"))).toEqual({
        token: "token with spaces & symbols",
        inherited: "from-parent",
      });
      // What comes back through a tool is still scrubbed.
      const seen = JSON.stringify(harness.models[0]?.seen ?? []);
      expect(seen).not.toContain("token with spaces & symbols");
      harness.connection.close();
    } finally {
      delete process.env.AURIGA_TEST_INHERITED;
    }
  });

  it("closes the MCP child when the session is closed", async () => {
    const marker = join(makeDir(), "exited.txt");
    const harness = await connect([assistant("done")]);
    const { sessionId } = await harness.agent.request("session/new", {
      cwd: makeDir(),
      mcpServers: [
        {
          name: "lifecycle",
          command: process.execPath,
          args: [lifecycleServerPath],
          env: [{ name: "EXIT_MARKER", value: marker }],
        },
      ],
    });

    await harness.agent.request("session/close", { sessionId });
    expect(existsSync(marker)).toBe(true);
    harness.connection.close();
  });
});

describe("ACP usage update (H3-9)", () => {
  const usageModel = (script: Step[]): AcpOptions["modelCatalog"] => ({
    load: async () => ({ current: "m", options: [{ value: "m", name: "m" }] }),
    make: () => new ScriptedModel(script, { promptTokens: 10, completionTokens: 5, totalTokens: 15 }),
  });

  const usageUpdates = (harness: Harness): Array<Record<string, unknown>> =>
    harness.updates
      .map((entry) => entry.update as Record<string, unknown>)
      .filter((update) => update.sessionUpdate === "usage_update");

  it("sends usage_update when the context window is configured", async () => {
    const harness = await connect([assistant("hi")], {
      contextWindowTokens: 50_000,
      modelCatalog: usageModel([assistant("hi")]),
    });
    const sessionId = await newSession(harness, makeDir());
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("go")] });

    expect(usageUpdates(harness)).toEqual([{ sessionUpdate: "usage_update", used: 15, size: 50_000 }]);
    harness.connection.close();
  });

  it("fails the prompt when the configured context window cannot hold the request", async () => {
    const harness = await connect([assistant("hi")], {
      contextWindowTokens: 1000,
      modelCatalog: usageModel([assistant("hi")]),
    });
    const sessionId = await newSession(harness, makeDir());
    await expect(
      harness.agent.request("session/prompt", { sessionId, prompt: [text("go")] }),
    ).rejects.toMatchObject({ code: -32603 });
    harness.connection.close();
  });

  it("sends no usage_update when the context window is unknown", async () => {
    const harness = await connect([assistant("hi")], { modelCatalog: usageModel([assistant("hi")]) });
    const sessionId = await newSession(harness, makeDir());
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("go")] });

    expect(usageUpdates(harness)).toEqual([]);
    harness.connection.close();
  });
});

describe("ACP workspace context and client system prompt (H4)", () => {
  it("puts AGENTS.md and the client's prompt above the built-in instructions", async () => {
    const harness = await connect([assistant("ok")], {
      context: async () => ({ agentsMd: "AGENTS-RULES" }),
    });
    const cwd = makeDir();
    const { sessionId } = await harness.agent.request("session/new", {
      cwd,
      mcpServers: [],
      systemPrompt: { mode: "append", content: [text("CLIENT-RULES")] },
    });
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("hi")] });

    const system = harness.models[0]?.seen[0]?.[0];
    expect(system?.role).toBe("system");
    const content = String(system?.content);
    expect(content).toContain("AGENTS-RULES");
    expect(content).toContain("CLIENT-RULES");
    // AGENTS.md first, the host's own prompt last (design §10).
    expect(content.indexOf("AGENTS-RULES")).toBeLessThan(content.indexOf("CLIENT-RULES"));
    // The client's prompt must not replace auriga's own instructions.
    expect(content).toContain("Auriga");
    harness.connection.close();
  });

  it("keeps --append-system-prompt below the client's prompt", async () => {
    const harness = await connect([assistant("ok")], {
      appendSystemPrompt: "FLAG-RULES",
      context: async () => ({}),
    });
    const cwd = makeDir();
    const { sessionId } = await harness.agent.request("session/new", {
      cwd,
      mcpServers: [],
      systemPrompt: { mode: "append", content: [text("CLIENT-RULES")] },
    });
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("hi")] });

    const content = String(harness.models[0]?.seen[0]?.[0]?.content);
    expect(content.indexOf("FLAG-RULES")).toBeLessThan(content.indexOf("CLIENT-RULES"));
    harness.connection.close();
  });

  it("rejects an unadvertised mode and creates no session", async () => {
    const harness = await connect([]);
    const cwd = makeDir();
    await expect(
      harness.agent.request("session/new", {
        cwd,
        mcpServers: [],
        systemPrompt: { mode: "override", content: [text("x")] },
      }),
    ).rejects.toMatchObject({ code: -32602 });
    const listed = await harness.agent.request("session/list", { cwd });
    expect(listed.sessions).toEqual([]);
    harness.connection.close();
  });

  it("rejects content it cannot read and creates no session", async () => {
    const harness = await connect([]);
    const cwd = makeDir();
    await expect(
      harness.agent.request("session/new", {
        cwd,
        mcpServers: [],
        systemPrompt: {
          mode: "append",
          content: [{ type: "resource_link", uri: "file:///tmp/x", name: "x" }],
        },
      }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      harness.agent.request("session/new", {
        cwd,
        mcpServers: [],
        systemPrompt: { mode: "append", content: [] },
      }),
    ).rejects.toMatchObject({ code: -32602 });
    const listed = await harness.agent.request("session/list", { cwd });
    expect(listed.sessions).toEqual([]);
    harness.connection.close();
  });

  it("applies the client's prompt to a loaded session too", async () => {
    const harness = await connect([assistant("ok")], { context: async () => ({}) });
    const cwd = makeDir();
    const { sessionId } = await harness.agent.request("session/new", { cwd, mcpServers: [] });
    await harness.agent.request("session/close", { sessionId });

    const loaded = await harness.agent.request("session/load", {
      sessionId,
      cwd,
      mcpServers: [],
      systemPrompt: { mode: "append", content: [text("LOADED-RULES")] },
    });
    expect(loaded.configOptions).toBeDefined();
    await harness.agent.request("session/prompt", { sessionId, prompt: [text("hi")] });
    const content = String(harness.models.at(-1)?.seen[0]?.[0]?.content);
    expect(content).toContain("LOADED-RULES");
    harness.connection.close();
  });
});
