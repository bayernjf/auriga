import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { PROTOCOL_VERSION, RequestError, agent, ndJsonStream } from "@agentclientprotocol/sdk";
import type {
  AgentApp,
  AgentContext,
  McpServer,
  SessionConfigOption,
  SystemPrompt,
} from "@agentclientprotocol/sdk";
import type { EventLog } from "../../log/event-log.js";
import { runAgentLoop } from "../../loop/loop.js";
import { DangerLevelPermission } from "../../permission/danger-level.js";
import { buildRuntime } from "../runtime.js";
import { SettingsHooks } from "../hooks/settings-hooks.js";
import type { HookSettings } from "../hooks/types.js";
import type { Runtime } from "../runtime.js";
import { hostEventFor, tapLog } from "../stream.js";
import { updateFor } from "../update.js";
import { InvalidSessionIdError, SessionStore } from "../session/store.js";
import { ClientPermission } from "./permission.js";
import { MapPluginHost } from "../../plugin/host.js";
import { closeMcpServers, connectMcpServers, mcpRootsForCwd } from "../../mcp/load.js";
import { createModelSamplingHandler } from "../../mcp/sampling.js";
import type { McpSamplingHandler } from "../../mcp/types.js";
import type { McpServerSpec } from "../../mcp/load.js";
import type { McpServerEntry } from "../../mcp/config.js";
import type { McpClient } from "../../mcp/client.js";
import { messageChunkFor, promptTextFrom, stopReasonFor } from "./map.js";
import { collectAgentsMd, discoverSkillDirs } from "../../context/workspace.js";
import { loadSkills } from "../../skill/load.js";
import type { ModelCatalog, ModelOption } from "../../model/catalog.js";
import type { SemanticMemoryStore } from "../../memory/semantic-store.js";
import { renderMemoryIndex } from "../../memory/index-render.js";
import type { Skill } from "../../skill/types.js";
import type { DangerLevel } from "../../types.js";
import { PlanController, PlanPermission, PlanStore } from "../../plan/plan.js";
import { PlanModeAssembler } from "../../plan/assembler.js";
import { updatePlanTool } from "../../plan/tool.js";
import { LspDiagnosticsService } from "../../lsp/diagnostics.js";
import type { LspServerSpec } from "../../lsp/config.js";

/** The one authentication method auriga has: usable model credentials. */
export const MODEL_CONFIG_AUTH_METHOD = "model-config";

/** The one configuration option auriga offers; it selects the session's model. */
export const MODEL_CONFIG_ID = "model";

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
  /** Where a session's model comes from, and what the client may switch it to. */
  modelCatalog: ModelCatalog;
  /** Baseline policy; H2-5 routes D1 and above through the client. */
  dangerLevel: DangerLevel;
  /** Turn budget of a single prompt, counted from where the session already is. */
  maxTurns: number;
  maxOutputTokens: number;
  systemPrompt?: string;
  /** Host instructions from `--append-system-prompt`; a client's own prompt goes after it. */
  appendSystemPrompt?: string;
  skills?: Skill[];
  /**
   * Workspace context for a session's cwd (`AGENTS.md` and the conventional
   * skill directories). Defaults to reading the real filesystem; tests and
   * embedders can supply their own.
   */
  context?: ContextProvider;
  memory?: SemanticMemoryStore;
  /** Root of the session tree; defaults to `~/.auriga/sessions`. */
  sessionRoot?: string;
  /** Servers from `--mcp-config`, connected for every session. */
  mcpServers?: McpServerEntry[];
  /** Opt-in MCP sampling: each session answers sampling/createMessage with its own model. */
  mcpSampling?: boolean;
  /** Context window of the model; `usage_update` is only sent when it is known. */
  contextWindowTokens?: number;
  /** `--no-budget`: keep the window for usage_update but disable the request budget. */
  noBudget?: boolean;
  /** Context compression threshold (`--compress`), same as the CLI. */
  compress?: number;
  /** Optional per-session repository symbol map. */
  repoMap?: import("../../context/repo-map.js").RepoMapOptions;
  /** Start sessions in read-only plan mode. */
  planMode?: boolean;
  /** Post-edit LSP servers; each session owns its language-server processes. */
  lsp?: LspServerSpec[];
  /** User-level hooks (`~/.auriga/settings.json`); absent disables them. */
  hookSettings?: HookSettings;
  /** Executor-level per-tool timeout in milliseconds (default 120000; 0 disables). */
  toolTimeoutMs?: number;
}

/** What a session picks up from its workspace, before any client prompt. */
export interface SessionContext {
  agentsMd?: string;
  skills?: Skill[];
}

export type ContextProvider = (cwd: string) => Promise<SessionContext>;

interface AcpSession {
  id: string;
  cwd: string;
  runtime: Runtime;
  planController: PlanController;
  /** The `model` config option this session currently holds. */
  modelValue: string;
  /** Shared by every prompt of the session, so a later prompt sees the earlier turns. */
  log: EventLog;
  /** MCP children this session started; closed with the session. */
  mcpClients: McpClient[];
  /** Set while a prompt is running; a second prompt is refused rather than queued. */
  abort: AbortController | undefined;
  /** Post-edit LSP service of this workspace; closed with the session. */
  lsp?: LspDiagnosticsService;
}

/**
 * The ACP surface of auriga: the four baseline methods plus the
 * `session/update` stream. Capabilities that are not implemented are not
 * declared, so a client cannot ask for them.
 */
export function createAcpApp(options: AcpOptions): AgentApp & { closeSessions(): Promise<void> } {
  const sessions = new Map<string, AcpSession>();

  /** The model choices, read once per connection: one hub round trip is enough. */
  let choices: Promise<{ current: string; options: ModelOption[] }> | undefined;
  const modelChoices = (): Promise<{ current: string; options: ModelOption[] }> =>
    (choices ??= options.modelCatalog.load());

  /** Build a session's runtime, connect its MCP servers and remember it. */
  const openSession = async (
    id: string,
    cwd: string,
    log: EventLog,
    client: AgentContext,
    specs: readonly McpServerSpec[],
    appended?: string,
    resumed = false,
  ): Promise<AcpSession> => {
    const model = await modelChoices();
    const context = await (options.context ?? workspaceContext)(cwd);
    const transcriptPath = new SessionStore({
      cwd,
      ...(options.sessionRoot !== undefined ? { root: options.sessionRoot } : {}),
    }).pathFor(id);
    const { runtime, planController } = sessionRuntime(
      options,
      cwd,
      id,
      client,
      model.current,
      context,
      appended,
      transcriptPath,
    );
    const lsp = options.lsp && options.lsp.length > 0
      ? new LspDiagnosticsService({ cwd, servers: options.lsp })
      : undefined;
    const sampling = options.mcpSampling
      ? createModelSamplingHandler({
          model: runtime.model,
          onUsage: ({ model: answered, usage }) => {
            if (usage) {
              log.append({
                type: "usage",
                usage,
                ...(answered.length > 0 && answered !== "unknown" ? { model: answered } : {}),
              });
            }
          },
          onSwitchEvents: (events) => {
            for (const event of events) log.append(event);
          },
        })
      : undefined;
    const session: AcpSession = {
      id,
      cwd,
      modelValue: model.current,
      runtime,
      planController,
      log,
      mcpClients: await attachMcpServers(runtime, specs, cwd, sampling),
      abort: undefined,
      ...(lsp ? { lsp } : {}),
    };
    // SessionStart belongs to the lifetime of the runtime, not to each prompt.
    await runtime.hostHooks?.sessionStart?.({
      sessionId: id,
      transcriptPath,
      cwd,
      permissionMode: options.planMode ? "plan" : "default",
      resumed,
    });
    sessions.set(id, session);
    return session;
  };

  /** Open a stored session for this connection; an open one is reused as is. */
  const openStored = async (
    sessionId: string,
    cwd: string,
    client: AgentContext,
    specs: readonly McpServerSpec[],
    appended?: string,
  ): Promise<AcpSession> => {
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
    return openSession(sessionId, store.cwd, log, client, specs, appended, true);
  };

  /** Abort the running turn, close the MCP children and forget the session. */
  const releaseSession = async (sessionId: string): Promise<void> => {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.abort?.abort();
    sessions.delete(sessionId);
    if (session.lsp) await session.lsp.close();
    await closeMcpServers(session.mcpClients);
  };

  const closeSessions = async (): Promise<void> => {
    for (const sessionId of [...sessions.keys()]) await releaseSession(sessionId);
  };

  const app = agent()
    .onRequest("initialize", ({ params }) => ({
      protocolVersion:
        params.protocolVersion <= PROTOCOL_VERSION ? params.protocolVersion : PROTOCOL_VERSION,
      agentInfo: { name: "auriga", version: options.version },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: {
          list: {},
          resume: {},
          close: {},
          delete: {},
          // Append only: `override` is not advertised and is rejected.
          systemPrompt: {},
        },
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
    .onRequest("session/new", async ({ params, client }) => {
      requireWorkspace(params.cwd);
      // Validated before anything is created: an unsupported prompt must not
      // leave a session behind (design §7.10).
      const appended = appendTextFrom(params.systemPrompt);
      const specs = mergeMcpSpecs(options.mcpServers ?? [], mcpSpecsFrom(params.mcpServers));
      const store = new SessionStore({
        cwd: params.cwd,
        ...(options.sessionRoot !== undefined ? { root: options.sessionRoot } : {}),
      });
      const created = store.create();
      const session = await openSession(created.id, store.cwd, created.log, client, specs, appended);
      return {
        sessionId: session.id,
        configOptions: configOptionsFor(await modelChoices(), session.modelValue),
      };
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
        const update = updateFor(event, session.runtime.config.cwd, previousText, options.contextWindowTokens);
        if (update) send(update);
      });

      const turnsBefore = session.log.events.filter((event) => event.type === "assistant").length;
      try {
        const term = await runAgentLoop(prompt, {
          assembler: session.runtime.assembler,
          model: session.runtime.model,
          registry: session.runtime.registry,
          executor: session.runtime.executor,
          backend: session.runtime.backend,
          config: { ...session.runtime.config, maxTurns: turnsBefore + options.maxTurns },
          sessionId: session.id,
          planSessionId: session.id,
          skipSessionStart: true,
          getPlanMode: () => session.planController.mode === "plan",
          log: stream.log,
          hooks: session.runtime.hooks,
          ...(session.runtime.hostHooks ? { hostHooks: session.runtime.hostHooks } : {}),
          ...(session.lsp ? { diagnostics: session.lsp } : {}),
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
      const appended = appendTextFrom(params.systemPrompt);
      const specs = mergeMcpSpecs(options.mcpServers ?? [], mcpSpecsFrom(params.mcpServers));
      const session = await openStored(params.sessionId, params.cwd, client, specs, appended);
      for (const update of replayUpdates(session.log, session.cwd)) {
        await client.notify("session/update", { sessionId: session.id, update });
      }
      return { configOptions: configOptionsFor(await modelChoices(), session.modelValue) };
    })
    .onRequest("session/resume", async ({ params, client }) => {
      const appended = appendTextFrom(params.systemPrompt);
      const specs = mergeMcpSpecs(options.mcpServers ?? [], mcpSpecsFrom(params.mcpServers));
      const session = await openStored(params.sessionId, params.cwd, client, specs, appended);
      return { configOptions: configOptionsFor(await modelChoices(), session.modelValue) };
    })
    .onRequest("session/set_config_option", async ({ params }) => {
      const session = sessions.get(params.sessionId);
      if (!session) throw RequestError.sessionNotFound(params.sessionId);
      if (params.configId !== MODEL_CONFIG_ID) {
        throw RequestError.invalidParams(
          { configId: params.configId },
          `unknown configuration option (auriga supports "${MODEL_CONFIG_ID}")`,
        );
      }
      const value = params.value;
      if (typeof value !== "string") {
        throw RequestError.invalidParams({ value }, "the model option takes a value id");
      }
      const model = await modelChoices();
      if (!model.options.some((option) => option.value === value)) {
        throw RequestError.invalidParams({ value }, `unknown model "${value}"`);
      }
      // The running prompt keeps the adapter it started with; the next one
      // gets the new model (design §7.9).
      session.modelValue = value;
      session.runtime.model = options.modelCatalog.make(value);
      return { configOptions: configOptionsFor(model, value) };
    })
    .onRequest("session/close", async ({ params }) => {
      // Idempotent: closing a session that is not open releases nothing and
      // still succeeds, so a client can close without tracking state.
      await releaseSession(params.sessionId);
      return {};
    })
    .onRequest("session/delete", async ({ params }) => {
      await releaseSession(params.sessionId);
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

  // Nothing else closes the MCP children once the editor disconnects.
  return Object.assign(app, { closeSessions });
}

/** The `model` config option as the client sees it, with the session's value. */
function configOptionsFor(
  model: { current: string; options: ModelOption[] },
  current: string,
): SessionConfigOption[] {
  return [
    {
      id: MODEL_CONFIG_ID,
      name: "Model",
      type: "select",
      category: "model",
      currentValue: current,
      options: model.options.map((option) => ({ value: option.value, name: option.name })),
    },
  ];
}

function requireWorkspace(cwd: string): void {
  if (!isAbsolute(cwd) || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
    throw RequestError.invalidParams({ cwd }, "cwd must be an absolute path to an existing directory");
  }
}

/**
 * ACP MCP servers to loader specs. stdio entries carry the four required
 * fields and fold `env` from `{name, value}` pairs into a map. HTTP entries
 * (`type: "http"` for Streamable HTTP, `type: "sse"` for legacy SSE) fold
 * `headers` the same way and mark SSE entries with `transport: "sse"`.
 */
export function mcpSpecsFrom(servers: readonly McpServer[] | undefined): McpServerSpec[] {
  return (servers ?? []).map((server) => {
    const raw = server as McpServer & { type?: string; headers?: unknown };
    if (raw.type === "http" || raw.type === "sse") {
      const url = (server as { url?: unknown }).url;
      if (typeof raw.name !== "string" || typeof url !== "string" || url.length === 0) {
        throw RequestError.invalidParams(
          { mcpServers: [String(raw.name)] },
          `an ${raw.type === "sse" ? "SSE" : "HTTP"} MCP server needs a name and a url`,
        );
      }
      const headers = headerMap(raw.headers, raw.name);
      return {
        name: raw.name,
        url,
        ...(raw.type === "sse" ? { transport: "sse" as const } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      };
    }
    if (raw.type !== undefined && raw.type !== "stdio") {
      throw RequestError.invalidParams(
        { mcpServers: [String(raw.name)] },
        `auriga connects stdio, Streamable HTTP and SSE MCP servers only (got "${raw.type}")`,
      );
    }
    const { name, command, args, env } = server as {
      name?: unknown;
      command?: unknown;
      args?: unknown;
      env?: unknown;
    };
    if (typeof name !== "string" || typeof command !== "string" || !Array.isArray(args) || !Array.isArray(env)) {
      throw RequestError.invalidParams(
        { mcpServers: [String(name)] },
        "a stdio MCP server needs name, command, args and env",
      );
    }
    const values: Record<string, string> = {};
    for (const item of env) {
      if (typeof item?.name !== "string" || typeof item?.value !== "string") {
        throw RequestError.invalidParams({ mcpServers: [name] }, "an MCP env entry needs a name and a value");
      }
      values[item.name] = item.value;
    }
    return { name, command, args: args.map((arg) => String(arg)), env: values };
  });
}

function headerMap(headers: unknown, serverName: string): Record<string, string> {
  if (headers === undefined) return {};
  if (!Array.isArray(headers)) {
    throw RequestError.invalidParams(
      { mcpServers: [serverName] },
      "an HTTP MCP server needs headers as an array of {name, value}",
    );
  }
  const values: Record<string, string> = {};
  for (const item of headers) {
    const header = item as { name?: unknown; value?: unknown } | undefined;
    if (typeof header?.name !== "string" || typeof header?.value !== "string") {
      throw RequestError.invalidParams(
        { mcpServers: [serverName] },
        "an MCP header entry needs a name and a value",
      );
    }
    values[header.name] = header.value;
  }
  return values;
}

/** Baseline servers first, the request's own entries winning on the same name. */
function mergeMcpSpecs(base: readonly McpServerSpec[], extra: readonly McpServerSpec[]): McpServerSpec[] {
  const byName = new Map<string, McpServerSpec>();
  for (const spec of base) byName.set(spec.name, spec);
  for (const spec of extra) byName.set(spec.name, spec);
  return [...byName.values()];
}

/**
 * Connect the session's MCP servers into its registry. One that fails to start
 * is reported on stderr and skipped: the session is still usable, and the
 * reason must not travel as an update, an error or model context (design §7.5).
 */
async function attachMcpServers(
  runtime: Runtime,
  specs: readonly McpServerSpec[],
  cwd: string,
  sampling?: McpSamplingHandler,
): Promise<McpClient[]> {
  return connectMcpServers(
    new MapPluginHost(runtime.registry),
    specs,
    mcpRootsForCwd(cwd),
    sampling ? { sampling } : {},
  );
}

function sessionRuntime(
  options: AcpOptions,
  cwd: string,
  sessionId: string,
  client: AgentContext,
  modelValue: string,
  context: SessionContext,
  appended?: string,
  transcriptPath?: string,
): { runtime: Runtime; planController: PlanController } {
  // An explicitly configured skill wins over a discovered one of the same name.
  const byName = new Map<string, Skill>();
  for (const skill of [...(options.skills ?? []), ...(context.skills ?? [])]) {
    if (!byName.has(skill.name)) byName.set(skill.name, skill);
  }
  const skills = [...byName.values()];
  const host = [options.appendSystemPrompt, appended].filter((part): part is string => !!part).join("\n\n");
  const hostHooks = options.hookSettings
    ? new SettingsHooks(options.hookSettings, {
        cwd,
        state: {
          sessionId,
          permissionMode: options.planMode ? "plan" : "default",
          ...(transcriptPath !== undefined ? { transcriptPath } : {}),
        },
      })
    : undefined;
  const planController = new PlanController(new PlanStore(cwd));
  planController.mode = options.planMode ? "plan" : "execute";
  const clientPermission = new ClientPermission(client, sessionId, new DangerLevelPermission(options.dangerLevel));
  const runtime = buildRuntime({
    cwd,
    maxTurns: options.maxTurns,
    maxOutputTokens: options.maxOutputTokens,
    dangerLevel: options.dangerLevel,
    // What the danger level allows runs silently; everything above it is put to
    // the client as a permission request.
    permission: new PlanPermission(clientPermission, () => planController.mode === "plan"),
    model: options.modelCatalog.make(modelValue),
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
    ...(context.agentsMd ? { agentsMd: context.agentsMd } : {}),
    ...(host ? { appendSystemPrompt: host } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(options.memory ? { memory: options.memory } : {}),
    ...(options.memory && options.memory.activeMemories.length > 0
      ? { memoryIndex: renderMemoryIndex(options.memory.activeMemories) }
      : {}),
    ...(options.compress !== undefined && options.compress > 0 ? { compress: options.compress } : {}),
    ...(options.repoMap !== undefined ? { repoMap: options.repoMap } : {}),
    ...(options.contextWindowTokens !== undefined && !options.noBudget
      ? { contextWindowTokens: options.contextWindowTokens }
      : {}),
    ...(options.toolTimeoutMs !== undefined ? { toolTimeoutMs: options.toolTimeoutMs } : {}),
    ...(hostHooks ? { hostHooks } : {}),
  });
  runtime.registry.register(updatePlanTool(planController));
  runtime.assembler = new PlanModeAssembler(runtime.assembler, planController);
  return { runtime, planController };
}

/**
 * The client's system prompt, in the one mode auriga supports. Anything else
 * is a client error: an unadvertised mode or a content block auriga cannot
 * read must not be silently treated as `append` with text (design §7.10).
 */
function appendTextFrom(systemPrompt: SystemPrompt | null | undefined): string | undefined {
  if (systemPrompt === undefined || systemPrompt === null) return undefined;
  if (systemPrompt.mode !== "append") {
    throw RequestError.invalidParams(
      { mode: systemPrompt.mode },
      'auriga only supports systemPrompt mode "append"',
    );
  }
  const blocks = systemPrompt.content;
  if (!Array.isArray(blocks) || blocks.length === 0) {
    throw RequestError.invalidParams({ content: blocks }, "systemPrompt content must not be empty");
  }
  const texts: string[] = [];
  for (const block of blocks) {
    if (block.type !== "text" || typeof block.text !== "string") {
      throw RequestError.invalidParams(
        { content: blocks },
        "systemPrompt content must be text blocks",
      );
    }
    texts.push(block.text);
  }
  return texts.join("\n");
}

/** `AGENTS.md` and the conventional skill directories of a session's cwd. */
async function workspaceContext(cwd: string): Promise<SessionContext> {
  const agentsMd = (await collectAgentsMd(cwd)).text;
  const { project, user } = await discoverSkillDirs(cwd);
  const dirs = [...project, ...user];
  if (dirs.length === 0) return agentsMd ? { agentsMd } : {};
  const result = await loadSkills(dirs);
  for (const failure of result.failures) {
    process.stderr.write(`[auriga] skill load failed: ${failure.dir} — ${failure.error}\n`);
  }
  const byName = new Map<string, Skill>();
  for (const skill of result.skills) if (!byName.has(skill.name)) byName.set(skill.name, skill);
  const skills = [...byName.values()];
  return {
    ...(agentsMd ? { agentsMd } : {}),
    ...(skills.length > 0 ? { skills } : {}),
  };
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
  const app = createAcpApp(options);
  const connection = app.connect(ndJsonStream(output, input));
  void connection.closed.then(() => app.closeSessions());
  return connection;
}
