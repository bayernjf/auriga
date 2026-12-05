import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { PROTOCOL_VERSION, RequestError, agent, ndJsonStream } from "@agentclientprotocol/sdk";
import type { AgentApp, AgentContext } from "@agentclientprotocol/sdk";
import type { EventLog } from "../../log/event-log.js";
import { runAgentLoop } from "../../loop/loop.js";
import { DangerLevelPermission } from "../../permission/danger-level.js";
import { buildRuntime } from "../runtime.js";
import type { Runtime } from "../runtime.js";
import { hostEventFor, tapLog } from "../stream.js";
import type { HostEvent } from "../stream.js";
import { InvalidSessionIdError, SessionStore } from "../session/store.js";
import { ClientPermission } from "./permission.js";
import {
  messageChunkFor,
  promptTextFrom,
  stopReasonFor,
  toolCallFor,
  toolCallUpdateFor,
} from "./map.js";
import type { ModelAdapter } from "../../model/adapter.js";
import type { SemanticMemoryStore } from "../../memory/semantic-store.js";
import type { Skill } from "../../skill/types.js";
import type { DangerLevel } from "../../types.js";

/** The one authentication method auriga has: usable model credentials. */
export const MODEL_CONFIG_AUTH_METHOD = "model-config";

export interface AcpOptions {
  /** Reported as `agentInfo.version`. */
  version: string;
  /**
   * Whether usable model credentials were resolved at startup. `authenticate`
   * can only confirm this; auriga never logs in on the user's behalf.
   */
  modelConfigured: boolean;
  /** Configuration guidance, repeated in the error when there is no usable model. */
  modelSetupHint?: string;
  /** One adapter per session, so a session never shares model state. */
  makeModel: () => ModelAdapter;
  /** Baseline policy; H2-5 routes D1 and above through the client. */
  dangerLevel: DangerLevel;
  /** Turn budget of a single prompt, counted from where the session already is. */
  maxTurns: number;
  maxOutputTokens: number;
  systemPrompt?: string;
  skills?: Skill[];
  memory?: SemanticMemoryStore;
  /** Root of the session tree; defaults to `~/.auriga/sessions`. */
  sessionRoot?: string;
}

interface AcpSession {
  id: string;
  cwd: string;
  runtime: Runtime;
  /** Shared by every prompt of the session, so a later prompt sees the earlier turns. */
  log: EventLog;
  /** Set while a prompt is running; a second prompt is refused rather than queued. */
  abort: AbortController | undefined;
}

/**
 * The ACP surface of auriga: the four baseline methods plus the
 * `session/update` stream. Capabilities that are not implemented are not
 * declared, so a client cannot ask for them.
 */
export function createAcpApp(options: AcpOptions): AgentApp {
  const sessions = new Map<string, AcpSession>();

  /** Open a stored session for this connection; an open one is reused as is. */
  const openStored = (sessionId: string, cwd: string, client: AgentContext): AcpSession => {
    requireWorkspace(cwd);
    const existing = sessions.get(sessionId);
    if (existing) return existing;

    const store = new SessionStore({ cwd, ...(options.sessionRoot !== undefined ? { root: options.sessionRoot } : {}) });
    let log: EventLog;
    try {
      log = store.load(sessionId);
    } catch (err) {
      if (err instanceof InvalidSessionIdError) {
        throw RequestError.invalidParams({ sessionId }, err.message);
      }
      throw RequestError.sessionNotFound(sessionId);
    }
    // Loading history must not have side effects: a tool call that never
    // settled is closed out with an error, never re-run (design §7.8).
    closeUnfinished(log);
    const session: AcpSession = {
      id: sessionId,
      cwd: store.cwd,
      runtime: sessionRuntime(options, store.cwd, sessionId, client),
      log,
      abort: undefined,
    };
    sessions.set(sessionId, session);
    return session;
  };

  return agent()
    .onRequest("initialize", ({ params }) => ({
      protocolVersion:
        params.protocolVersion <= PROTOCOL_VERSION ? params.protocolVersion : PROTOCOL_VERSION,
      agentInfo: { name: "auriga", version: options.version },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {} },
      },
      authMethods: [
        {
          id: MODEL_CONFIG_AUTH_METHOD,
          name: "Model configuration",
          description:
            "auriga authenticates with model credentials. Configure hubUrl + hubToken in " +
            "~/.auriga/model.json, or set MODEL_HUB_URL + MODEL_HUB_TOKEN (or " +
            "MODEL_HUB_BASE_URL + MODEL_HUB_API_KEY + MODEL_NAME).",
        },
      ],
    }))
    .onRequest("authenticate", ({ params }) => {
      if (params.methodId !== MODEL_CONFIG_AUTH_METHOD) {
        throw RequestError.invalidParams(
          { methodId: params.methodId },
          `unknown authentication method (auriga supports "${MODEL_CONFIG_AUTH_METHOD}")`,
        );
      }
      if (!options.modelConfigured) {
        throw RequestError.internalError(
          { methodId: params.methodId },
          `no usable model configuration; ${options.modelSetupHint ?? "configure model credentials and restart auriga"}`,
        );
      }
      return {};
    })
    .onRequest("session/new", ({ params, client }) => {
      requireWorkspace(params.cwd);
      rejectMcpServers(params.mcpServers);
      const store = new SessionStore({
        cwd: params.cwd,
        ...(options.sessionRoot !== undefined ? { root: options.sessionRoot } : {}),
      });
      const created = store.create();
      sessions.set(created.id, {
        id: created.id,
        cwd: store.cwd,
        runtime: sessionRuntime(options, store.cwd, created.id, client),
        log: created.log,
        abort: undefined,
      });
      return { sessionId: created.id };
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      const session = sessions.get(params.sessionId);
      if (!session) throw RequestError.sessionNotFound(params.sessionId);
      if (session.abort) {
        throw RequestError.internalError(
          { sessionId: session.id },
          "a prompt is already running in this session",
        );
      }
      const prompt = promptTextFrom(params.prompt);

      const abort = new AbortController();
      session.abort = abort;

      // Writes are queued so the client sees the stream in the order the run
      // produced it, and so nothing is still in flight when prompt responds.
      const previousText = new Map<string, string>();
      let queue: Promise<void> = Promise.resolve();
      const send = (update: Record<string, unknown>): void => {
        queue = queue
          .then(() => client.notify("session/update", { sessionId: session.id, update }))
          .catch(() => {
            /* the connection is gone; the prompt response still reports the outcome */
          });
      };
      const stream = tapLog(session.log, (event) => {
        const update = updateFor(event, session.runtime.config.cwd, previousText);
        if (update) send(update);
      });

      const turnsBefore = session.log.events.filter((event) => event.type === "assistant").length;
      try {
        const term = await runAgentLoop(prompt, {
          assembler: session.runtime.assembler,
          model: session.runtime.model,
          registry: session.runtime.registry,
          executor: session.runtime.executor,
          config: { ...session.runtime.config, maxTurns: turnsBefore + options.maxTurns },
          log: stream.log,
          onDelta: stream.onDelta,
          signal: abort.signal,
        });
        await queue;
        return { stopReason: stopReasonFor(term) };
      } finally {
        session.abort = undefined;
      }
    })
    .onNotification("session/cancel", ({ params }) => {
      // A notification gets no response, so an unknown session is simply ignored.
      sessions.get(params.sessionId)?.abort?.abort();
    })
    .onRequest("session/list", ({ params }) => {
      const filter = params.cwd ?? undefined;
      const store = new SessionStore({
        cwd: filter ?? process.cwd(),
        ...(options.sessionRoot !== undefined ? { root: options.sessionRoot } : {}),
      });
      const entries = filter === undefined ? store.listAll() : store.list();
      return {
        sessions: entries.map((entry) => ({
          sessionId: entry.sessionId,
          cwd: entry.cwd,
          title: entry.title,
          updatedAt: new Date(entry.updatedAt).toISOString(),
        })),
      };
    })
    .onRequest("session/load", async ({ params, client }) => {
      rejectMcpServers(params.mcpServers);
      const session = openStored(params.sessionId, params.cwd, client);
      for (const update of replayUpdates(session.log, session.cwd)) {
        await client.notify("session/update", { sessionId: session.id, update });
      }
      return {};
    })
    .onRequest("session/resume", ({ params, client }) => {
      rejectMcpServers(params.mcpServers);
      openStored(params.sessionId, params.cwd, client);
      return {};
    })
    .onRequest("session/close", ({ params }) => {
      // Idempotent: closing a session that is not open releases nothing and
      // still succeeds, so a client can close without tracking state.
      const session = sessions.get(params.sessionId);
      if (session) {
        session.abort?.abort();
        sessions.delete(params.sessionId);
      }
      return {};
    })
    .onRequest("session/delete", ({ params }) => {
      const session = sessions.get(params.sessionId);
      if (session) {
        session.abort?.abort();
        sessions.delete(params.sessionId);
      }
      try {
        new SessionStore({
          cwd: process.cwd(),
          ...(options.sessionRoot !== undefined ? { root: options.sessionRoot } : {}),
        }).deleteAnywhere(params.sessionId);
      } catch (err) {
        if (err instanceof InvalidSessionIdError) {
          throw RequestError.invalidParams({ sessionId: params.sessionId }, err.message);
        }
        throw err;
      }
      // A session that is not there is not an error: delete is idempotent.
      return {};
    });
}

function requireWorkspace(cwd: string): void {
  if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
    throw RequestError.invalidParams({ cwd }, "cwd must be an absolute path to an existing directory");
  }
}

function rejectMcpServers(servers: Array<{ name: string }> | undefined): void {
  if (!servers || servers.length === 0) return;
  throw RequestError.invalidParams(
    { mcpServers: servers.map((server) => server.name) },
    "auriga does not connect MCP servers yet",
  );
}

function sessionRuntime(options: AcpOptions, cwd: string, sessionId: string, client: AgentContext): Runtime {
  return buildRuntime({
    cwd,
    maxTurns: options.maxTurns,
    maxOutputTokens: options.maxOutputTokens,
    dangerLevel: options.dangerLevel,
    // What the danger level allows runs silently; everything above it is put to
    // the client as a permission request.
    permission: new ClientPermission(client, sessionId, new DangerLevelPermission(options.dangerLevel)),
    model: options.makeModel(),
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
    ...(options.skills ? { skills: options.skills } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
  });
}

/** Close out tool calls that never settled; loading history must not re-run them. */
function closeUnfinished(log: EventLog): void {
  for (const pending of log.pendingEffects()) {
    log.append({
      type: "tool_error",
      call: pending.call,
      effectId: pending.effectId,
      error: "会话被中断，未执行完",
    });
  }
}

/** The stored history as `session/update` payloads, in the order it happened. */
function replayUpdates(log: EventLog, cwd: string): Record<string, unknown>[] {
  const updates: Record<string, unknown>[] = [];
  let messages = 0;
  for (const event of log.events) {
    if (event.type === "goal" || event.type === "steering") {
      updates.push({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: event.message.content },
      });
      continue;
    }
    if (event.type === "assistant") {
      if (event.message.content) updates.push(messageChunkFor(event.message.content, `msg_${++messages}`));
      continue;
    }
    const mapped = hostEventFor(event);
    if (!mapped) continue;
    // The file already holds the new content, so a replayed write has no
    // "before" text to diff against; the update still reports the outcome.
    const update = updateFor(mapped, cwd, new Map());
    if (update) updates.push(update);
  }
  return updates;
}

/** Serve the agent over a pair of byte streams; the CLI passes stdio. */
export function serveAcp(
  options: AcpOptions,
  input: ReadableStream<Uint8Array>,
  output: WritableStream<Uint8Array>,
) {
  return createAcpApp(options).connect(ndJsonStream(output, input));
}

function updateFor(
  event: HostEvent,
  cwd: string,
  previousText: Map<string, string>,
): Record<string, unknown> | undefined {
  switch (event.type) {
    case "text_delta":
      return messageChunkFor(event.text, event.messageId);
    case "tool_start":
      capturePreviousText(event.call.name, event.call.id, event.call.arguments.path, cwd, previousText);
      return { sessionUpdate: "tool_call", ...toolCallFor(event.call, cwd) };
    case "tool_end":
      return {
        sessionUpdate: "tool_call_update",
        ...toolCallUpdateFor(event.call, event.result, {
          cwd,
          ...(previousText.has(event.call.id) ? { previousText: previousText.get(event.call.id) } : {}),
        }),
      };
    // `usage` needs a context window size auriga does not know yet (H3), and
    // `stopped` belongs to the prompt response, not to the update stream.
    default:
      return undefined;
  }
}

/**
 * A diff needs the file as it was before the write, and by the time the tool
 * settles the file is already new. Read it while the call starts.
 */
function capturePreviousText(
  name: string,
  callId: string,
  path: unknown,
  cwd: string,
  previousText: Map<string, string>,
): void {
  if (name !== "write_file" || typeof path !== "string") return;
  const file = resolve(cwd, path);
  try {
    previousText.set(callId, existsSync(file) ? readFileSync(file, "utf8") : "");
  } catch {
    previousText.set(callId, "");
  }
}
