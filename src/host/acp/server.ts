import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { PROTOCOL_VERSION, RequestError, agent, ndJsonStream } from "@agentclientprotocol/sdk";
import type { AgentApp } from "@agentclientprotocol/sdk";
import { InMemoryEventLog } from "../../log/event-log.js";
import { runAgentLoop } from "../../loop/loop.js";
import { DangerLevelPermission } from "../../permission/danger-level.js";
import { buildRuntime } from "../runtime.js";
import type { Runtime } from "../runtime.js";
import { tapLog } from "../stream.js";
import type { HostEvent } from "../stream.js";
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
}

interface AcpSession {
  id: string;
  runtime: Runtime;
  /** Shared by every prompt of the session, so a later prompt sees the earlier turns. */
  log: InMemoryEventLog;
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

  return agent()
    .onRequest("initialize", ({ params }) => ({
      protocolVersion:
        params.protocolVersion <= PROTOCOL_VERSION ? params.protocolVersion : PROTOCOL_VERSION,
      agentInfo: { name: "auriga", version: options.version },
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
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
      const { cwd } = params;
      if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
        throw RequestError.invalidParams({ cwd }, "cwd must be an absolute path to an existing directory");
      }
      if (params.mcpServers.length > 0) {
        throw RequestError.invalidParams(
          { mcpServers: params.mcpServers.map((server) => server.name) },
          "auriga does not connect MCP servers yet",
        );
      }
      const id = randomUUID();
      sessions.set(id, {
        id,
        runtime: buildRuntime({
          cwd,
          maxTurns: options.maxTurns,
          maxOutputTokens: options.maxOutputTokens,
          dangerLevel: options.dangerLevel,
          // What the danger level allows runs silently; everything above it is
          // put to the client as a permission request.
          permission: new ClientPermission(client, id, new DangerLevelPermission(options.dangerLevel)),
          model: options.makeModel(),
          ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
          ...(options.skills ? { skills: options.skills } : {}),
          ...(options.memory ? { memory: options.memory } : {}),
        }),
        log: new InMemoryEventLog(),
        abort: undefined,
      });
      return { sessionId: id };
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
    });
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
