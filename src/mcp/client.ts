import { McpHttpSessionExpiredError } from "./http.js";
import type {
  McpCallToolResult,
  McpCompletionArgument,
  McpCompletionReference,
  McpCompletionResult,
  McpGetPromptResult,
  McpNotification,
  McpNotificationHandler,
  McpServerRequest,
  McpServerRequestContext,
  McpServerRequestHandler,
  McpServerResponse,
  McpInitializeResult,
  McpPrompt,
  McpPromptMessage,
  McpRequestOptions,
  McpResource,
  McpResourceContent,
  McpResourceTemplate,
  McpRoot,
  McpSamplingHandler,
  McpServerCapabilities,
  McpTool,
  JsonRpcId,
} from "./types.js";
import type { McpStreamHandle, McpTransport } from "./stdio.js";
import type { McpSubscriptionStore } from "./subscription-store.js";
import { parseSamplingRequest, validateSamplingResult } from "./sampling.js";
import {
  MCP_ERROR_UNSUPPORTED_VERSION,
  MCP_MRTR_METHODS,
  MODERN_PROTOCOL_VERSION,
  SUPPORTED_MODERN_VERSIONS,
  META_SERVER_INFO,
  McpRpcError,
  acknowledgedFilterOf,
  isModernProtocolErrorCode,
  isRecord,
  listenFilterKey,
  isEmptyListenFilter,
  selectMutualModernVersion,
  streamKeyOf,
  subscriptionIdOf,
  supportedVersionsFromData,
  withModernMeta,
  type McpListenFilter,
} from "./modern.js";

export { MODERN_PROTOCOL_VERSION } from "./modern.js";
export type { McpListenFilter } from "./modern.js";

export const LEGACY_PROTOCOL_VERSION = "2024-11-05";
export const STREAMABLE_HTTP_PROTOCOL_VERSION = "2025-03-26";

/**
 * Default preferred revision for stdio and Streamable HTTP: 2025-06-18 stays
 * the out-of-the-box default so existing session-based servers are not probed
 * differently; pass `preferredProtocolVersion: "2026-07-28"` (or MCP config
 * `protocolVersion: "2026-07-28"`) to opt into the stateless revision with
 * automatic legacy fallback. Legacy HTTP+SSE stays on 2024-11-05.
 */
export const PROTOCOL_VERSION = "2025-06-18";

/**
 * Handshake-era revisions this client can actually speak. A legacy server that
 * negotiates a version outside this set is refused, because continuing would
 * mean guessing at a wire shape the client does not implement. Modern
 * revisions live in SUPPORTED_MODERN_VERSIONS.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  LEGACY_PROTOCOL_VERSION,
  STREAMABLE_HTTP_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
]);

const ALL_SUPPORTED_LABEL = [
  ...SUPPORTED_PROTOCOL_VERSIONS,
  ...SUPPORTED_MODERN_VERSIONS,
].join(", ");

/** Safety cap against a server that never stops returning a next cursor. */
const MAX_LIST_PAGES = 1000;
/** Safety cap on MRTR round trips for one client request. */
const MAX_MRTR_ROUNDS = 8;
const DEFAULT_DISCOVERY_TIMEOUT_MS = 3_000;
const DEFAULT_SUBSCRIPTION_ACK_TIMEOUT_MS = 5_000;
const CLIENT_INFO = { name: "auriga", version: "0.1.0" };

export interface McpClientOptions {
  /** Version offered in `initialize` or `_meta` (`"2026-07-28"` enables modern mode). */
  preferredProtocolVersion?: string;
  /** Filesystem roots advertised to the server (MCP `roots/list`). */
  roots?: readonly McpRoot[];
  /** Timeout for the `server/discover` probe (default 3000ms). */
  discoveryTimeoutMs?: number;
  /** Timeout waiting for a `subscriptions/listen` acknowledgment (default 5000ms). */
  subscriptionAckTimeoutMs?: number;
  /** Optional cross-process persistence store for desired resource subscriptions. */
  subscriptionStore?: McpSubscriptionStore;
  /** Server key inside `subscriptionStore` (used when subscriptionStore is provided). */
  subscriptionServerKey?: string;
  /**
   * Opt-in handler for `sampling/createMessage` (legacy server requests and
   * 2026-07-28 MRTR inputRequests). Advertising the `sampling` capability is
   * tied to providing this callback, so a server cannot spend model calls on a
   * session that did not ask for it.
   */
  sampling?: McpSamplingHandler;
}

/** initialize or discover returned a protocol version this client cannot speak. */
export class McpVersionError extends Error {
  constructor(public readonly serverVersion: string) {
    super(
      `MCP server speaks protocol version "${serverVersion}", ` +
        `but auriga only supports ${ALL_SUPPORTED_LABEL}`,
    );
    this.name = "McpVersionError";
  }
}

interface ListenAckWaiter {
  resolve: (filter: McpListenFilter) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * MCP client over a transport, covering tools, resources, prompts, completion,
 * and subscriptions. Speaks both legacy handshake-era revisions (2024-11-05,
 * 2025-03-26, 2025-06-18) and the stateless 2026-07-28 revision (per-request
 * `_meta`, `server/discover` era probe, MRTR, `subscriptions/listen`).
 */
export class McpClient {
  private transport: McpTransport;
  private _capabilities: McpServerCapabilities = {};
  private preferredProtocolVersion: string;
  private readonly modernPreferred: boolean;
  private era: "legacy" | "modern" = "legacy";
  private modernVersion = MODERN_PROTOCOL_VERSION;
  private closed = false;
  private discoveryTimeoutMs: number;
  private subscriptionAckTimeoutMs: number;
  private readonly clientCapabilities: Record<string, unknown>;
  private reconnectPromise: Promise<void> | undefined;
  private sessionGeneration = 0;
  private readonly resourceSubscriptions = new Set<string>();
  private readonly subscriptionStore: McpSubscriptionStore | undefined;
  private readonly subscriptionServerKey: string | undefined;
  private storeLoaded = false;
  private readonly listChangedInterest = {
    toolsListChanged: false,
    promptsListChanged: false,
    resourcesListChanged: false,
  };
  private activeListen: { handle: McpStreamHandle; filterKey: string } | undefined;
  private listenQueue: Promise<void> = Promise.resolve();
  private listenGeneration = 0;
  private listenReconnectAttempts = 0;
  private listenReconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private listenOpeningCount = 0;
  private readonly listenAckWaiters = new Map<string, ListenAckWaiter>();
  private readonly earlyListenAcks = new Map<string, McpListenFilter>();
  private readonly roots: McpRoot[] | undefined;
  private readonly sampling: McpSamplingHandler | undefined;
  private readonly notificationHandlers = new Set<McpNotificationHandler>();
  private serverRequestHandler?: McpServerRequestHandler;

  constructor(transport: McpTransport, options: McpClientOptions = {}) {
    this.transport = transport;
    const preferred =
      options.preferredProtocolVersion ?? transport.defaultProtocolVersion ?? PROTOCOL_VERSION;
    if (
      !SUPPORTED_PROTOCOL_VERSIONS.has(preferred) &&
      !SUPPORTED_MODERN_VERSIONS.has(preferred)
    ) {
      throw new Error(
        `MCP client cannot offer protocol version "${preferred}"; supported: ${ALL_SUPPORTED_LABEL}`,
      );
    }
    this.preferredProtocolVersion = preferred;
    this.modernPreferred = SUPPORTED_MODERN_VERSIONS.has(preferred);
    this.discoveryTimeoutMs = options.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
    this.subscriptionAckTimeoutMs =
      options.subscriptionAckTimeoutMs ?? DEFAULT_SUBSCRIPTION_ACK_TIMEOUT_MS;
    this.subscriptionStore = options.subscriptionStore;
    this.subscriptionServerKey = options.subscriptionServerKey;
    this.roots = options.roots?.map((root) => ({ ...root }));
    this.sampling = options.sampling;
    this.clientCapabilities = {
      ...(this.roots !== undefined ? { roots: {} } : {}),
      ...(this.sampling !== undefined ? { sampling: {} } : {}),
    };
    this.transport.setNotificationHandler?.((notification) => {
      this.trackListenNotification(notification);
      for (const handler of [...this.notificationHandlers]) {
        try {
          handler(notification);
        } catch {
          // A listener must not break the transport or other listeners.
        }
      }
    });
    this.transport.setRequestHandler?.((request, context) => this.handleServerRequest(request, context));
  }

  /** True once the connection is running under stateless MCP (2026-07-28). */
  get isModernProtocol(): boolean {
    return this.era === "modern";
  }

  /** Capabilities the server advertised during initialize or server/discover. */
  get capabilities(): McpServerCapabilities {
    return this._capabilities;
  }

  /** Take over non-ping server-initiated requests (legacy) or MRTR inputs (modern). */
  setRequestHandler(handler: McpServerRequestHandler): void {
    this.serverRequestHandler = handler;
  }

  private async handleServerRequest(
    request: McpServerRequest,
    context: McpServerRequestContext,
  ): Promise<McpServerResponse> {
    if (this.era !== "modern" && request.method === "ping") return { result: {} };
    if (request.method === "roots/list" && this.roots !== undefined) {
      return { result: { roots: this.roots.map((root) => ({ ...root })) } };
    }
    if (request.method === "sampling/createMessage" && this.sampling !== undefined) {
      try {
        const params = parseSamplingRequest(request.params);
        return { result: validateSamplingResult(await this.sampling(params, context)) };
      } catch (error) {
        const detailed = error as { code?: unknown };
        const code = typeof detailed?.code === "number" ? detailed.code : -32603;
        return {
          error: { code, message: error instanceof Error ? error.message : String(error) },
        };
      }
    }
    if (!this.serverRequestHandler) {
      return {
        error: { code: -32601, message: `MCP server request "${request.method}" is not supported` },
      };
    }
    try {
      return await this.serverRequestHandler(request, context);
    } catch (error) {
      const detailed = error as { code?: unknown };
      const code = typeof detailed?.code === "number" ? detailed.code : -32603;
      return {
        error: { code, message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  async connect(): Promise<McpInitializeResult> {
    if (this.closed) throw new Error("MCP client is closed");
    await this.transport.start();

    if (this.modernPreferred) {
      const modernResult = await this.tryModernConnect();
      if (modernResult !== null) {
        this.era = "modern";
        this._capabilities = modernResult.capabilities;
        await this.restoreResourceSubscriptions();
        return modernResult;
      }
    }

    // Legacy handshake-era path (either explicitly preferred or fell back).
    this.era = "legacy";
    this.transport.setModernMode?.(false);
    this.transport.setProtocolVersion?.("");
    const raw = await this.transport.request("initialize", {
      protocolVersion: this.preferredProtocolVersion,
      capabilities: this.clientCapabilities,
      clientInfo: { ...CLIENT_INFO },
    });
    const result = raw as Partial<McpInitializeResult> | undefined;
    const info = result?.serverInfo;
    if (!info) throw new Error("MCP initialize response missing serverInfo");

    const serverVersion = result?.protocolVersion;
    if (typeof serverVersion !== "string" || serverVersion.length === 0) {
      throw new Error("MCP initialize response missing protocolVersion");
    }
    if (!SUPPORTED_PROTOCOL_VERSIONS.has(serverVersion)) {
      throw new McpVersionError(serverVersion);
    }

    // Let HTTP transports stamp the negotiated version on every request from
    // `notifications/initialized` onward (required by 2025-06-18).
    this.transport.setProtocolVersion?.(serverVersion);
    this._capabilities = result?.capabilities ?? {};
    await this.transport.notify("notifications/initialized");
    this.transport.openNotificationStream?.();
    await this.restoreResourceSubscriptions();
    return {
      protocolVersion: serverVersion,
      capabilities: this._capabilities,
      serverInfo: info,
      ...(result?.instructions !== undefined ? { instructions: result.instructions } : {}),
    };
  }

  /**
   * Dual-era modern connection (versioning.mdx + transport binding pages):
   * - stdio: probe `server/discover` with modern `_meta`. DiscoverResult or a
   *   recognized modern error means modern; any other error/timeout means
   *   legacy and falls back to `initialize` (never keyed to one error code).
   * - HTTP: attempt a modern POST and inspect non-2xx bodies: recognized modern
   *   errors stay modern (-32022 retries with a mutually supported version);
   *   a 4xx without a recognized modern error falls back to `initialize`.
   */
  private async tryModernConnect(): Promise<McpInitializeResult | null> {
    if (!this.transport.modernProbeStyle) {
      throw new Error(
        `MCP ${this.preferredProtocolVersion} stateless protocol is not supported on legacy HTTP+SSE transport`,
      );
    }
    const style = this.transport.modernProbeStyle;
    const attemptVersion = this.preferredProtocolVersion;

    this.transport.setModernMode?.(true);
    this.transport.setProtocolVersion?.(attemptVersion);

    let raw: unknown;
    try {
      raw = await this.probeDiscover(attemptVersion);
    } catch (error) {
      if (error instanceof McpRpcError && error.code === MCP_ERROR_UNSUPPORTED_VERSION) {
        return this.handleDiscoverUnsupportedVersion(supportedVersionsFromData(error.data), attemptVersion);
      }
      if (error instanceof McpRpcError && isModernProtocolErrorCode(error.code)) {
        // Recognized modern error (-32020 / -32021): server is modern; surface it.
        throw error;
      }
      if (style === "http") {
        const isLegacyHttpResponse =
          error instanceof McpRpcError &&
          ((error.status !== undefined && error.status >= 400 && error.status < 500) ||
            error.code === -32601);
        if (!isLegacyHttpResponse) throw error;
      }
      // Legacy fallback: clear modern mode so initialize is sent cleanly.
      this.transport.setModernMode?.(false);
      this.transport.setProtocolVersion?.("");
      return null;
    }

    if (!isRecord(raw) || !Array.isArray(raw.supportedVersions)) {
      // Unrecognized shape: not a DiscoverResult.
      if (style === "http") {
        throw new Error('MCP server/discover returned an invalid result (missing supportedVersions)');
      }
      this.transport.setModernMode?.(false);
      this.transport.setProtocolVersion?.("");
      return null;
    }

    const supported = raw.supportedVersions.filter((v): v is string => typeof v === "string");
    const mutualModern = selectMutualModernVersion(supported, attemptVersion);
    if (mutualModern) return this.finishModernConnect(raw, mutualModern);

    const mutualLegacy = supported.find((v) => SUPPORTED_PROTOCOL_VERSIONS.has(v));
    if (mutualLegacy) {
      this.preferredProtocolVersion = mutualLegacy;
      this.transport.setModernMode?.(false);
      this.transport.setProtocolVersion?.("");
      return null;
    }
    throw new McpVersionError(supported.join(", ") || "unknown");
  }

  private async handleDiscoverUnsupportedVersion(
    supported: string[],
    attemptVersion: string,
  ): Promise<McpInitializeResult | null> {
    const mutualModern = selectMutualModernVersion(supported, attemptVersion);
    if (mutualModern && mutualModern !== attemptVersion) {
      // Server explicitly advertised modern versions excluding our offer; retry
      // server/discover once with a version it supports. Still do not initialize.
      try {
        const raw = await this.probeDiscover(mutualModern);
        if (isRecord(raw) && Array.isArray(raw.supportedVersions)) {
          return this.finishModernConnect(raw, mutualModern);
        }
        throw new McpRpcError(
          MCP_ERROR_UNSUPPORTED_VERSION,
          `MCP server/discover retry failed for version ${mutualModern}`,
        );
      } catch (error) {
        throw error;
      }
    }
    const mutualLegacy = supported.find((v) => SUPPORTED_PROTOCOL_VERSIONS.has(v));
    if (mutualLegacy) {
      this.preferredProtocolVersion = mutualLegacy;
      this.transport.setModernMode?.(false);
      this.transport.setProtocolVersion?.("");
      return null;
    }
    throw new McpVersionError(supported.join(", ") || "unknown");
  }

  private async probeDiscover(version: string): Promise<unknown> {
    this.transport.setProtocolVersion?.(version);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.discoveryTimeoutMs);
    timer.unref?.();
    try {
      return await this.transport.request(
        "server/discover",
        withModernMeta(undefined, version, this.clientCapabilities, CLIENT_INFO),
        { signal: controller.signal },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private finishModernConnect(raw: Record<string, unknown>, version: string): McpInitializeResult {
    this.modernVersion = version;
    this.transport.setProtocolVersion?.(version);
    this.transport.setModernMode?.(true);
    const capabilities = isRecord(raw.capabilities) ? raw.capabilities : {};
    const meta = isRecord(raw._meta) ? raw._meta : {};
    const rawInfo = meta[META_SERVER_INFO];
    const serverInfo =
      isRecord(rawInfo) && typeof rawInfo.name === "string" && typeof rawInfo.version === "string"
        ? { name: rawInfo.name, version: rawInfo.version }
        : { name: "mcp-server", version: "0.0.0" };
    return {
      protocolVersion: version,
      capabilities,
      serverInfo,
      ...(typeof raw.instructions === "string" ? { instructions: raw.instructions } : {}),
    };
  }

  async listTools(options?: McpRequestOptions): Promise<McpTool[]> {
    return this.requestList<McpTool>("tools/list", "tools", options);
  }

  async callTool(
    name: string,
    args: unknown,
    options?: McpRequestOptions,
  ): Promise<McpCallToolResult> {
    const result = await this.request("tools/call", { name, arguments: args }, options);
    return result as McpCallToolResult;
  }

  async listResources(options?: McpRequestOptions): Promise<McpResource[]> {
    return this.requestList<McpResource>("resources/list", "resources", options);
  }

  async listResourceTemplates(options?: McpRequestOptions): Promise<McpResourceTemplate[]> {
    return this.requestList<McpResourceTemplate>(
      "resources/templates/list",
      "resourceTemplates",
      options,
    );
  }

  async readResource(uri: string, options?: McpRequestOptions): Promise<McpResourceContent[]> {
    const result = await this.request("resources/read", { uri }, options);
    const contents = (result as { contents?: McpResourceContent[] } | undefined)?.contents;
    if (!Array.isArray(contents)) throw new Error("MCP resources/read response missing contents array");
    return contents;
  }

  /** Desired resource URIs currently tracked by the client (sorted copy). */
  get desiredResourceSubscriptions(): readonly string[] {
    return [...this.resourceSubscriptions].sort();
  }

  async subscribeResource(uri: string, options?: McpRequestOptions): Promise<void> {
    if (this.era === "modern") {
      await this.enqueueListenUpdate(async () => {
        const nextUris = new Set(this.resourceSubscriptions);
        nextUris.add(uri);
        await this.applyModernListenFilter(this.buildListenFilter(nextUris));
        this.resourceSubscriptions.add(uri);
        await this.persistSubscriptions();
      });
      return;
    }
    await this.request("resources/subscribe", { uri }, options);
    this.resourceSubscriptions.add(uri);
    await this.persistSubscriptions();
  }

  async unsubscribeResource(uri: string, options?: McpRequestOptions): Promise<void> {
    if (this.era === "modern") {
      await this.enqueueListenUpdate(async () => {
        const nextUris = new Set(this.resourceSubscriptions);
        nextUris.delete(uri);
        await this.applyModernListenFilter(this.buildListenFilter(nextUris));
        this.resourceSubscriptions.delete(uri);
        await this.persistSubscriptions();
      });
      return;
    }
    await this.request("resources/unsubscribe", { uri }, options);
    this.resourceSubscriptions.delete(uri);
    await this.persistSubscriptions();
  }

  private async persistSubscriptions(): Promise<void> {
    if (!this.subscriptionStore || this.subscriptionServerKey === undefined) return;
    try {
      await this.subscriptionStore.save(this.subscriptionServerKey, [...this.resourceSubscriptions]);
    } catch {
      // Persistence is best-effort: the server-side subscription already changed.
    }
  }

  private async loadPersistedSubscriptionsOnce(): Promise<void> {
    if (this.storeLoaded) return;
    this.storeLoaded = true;
    if (!this.subscriptionStore || this.subscriptionServerKey === undefined) return;
    try {
      const persisted = await this.subscriptionStore.load(this.subscriptionServerKey);
      for (const uri of persisted) this.resourceSubscriptions.add(uri);
    } catch {
      // Corrupted or unreadable state must never block MCP connection.
    }
  }

  /**
   * Opt in to list-changed notifications. Modern servers never emit change
   * notifications unless requested via `subscriptions/listen`; legacy servers
   * already push them without a filter, so legacy is a no-op.
   */
  async setListChangedSubscriptions(filter: {
    toolsListChanged?: boolean;
    promptsListChanged?: boolean;
    resourcesListChanged?: boolean;
  }): Promise<void> {
    if (this.era !== "modern") return;
    await this.enqueueListenUpdate(async () => {
      const nextInterest = { ...this.listChangedInterest };
      if (filter.toolsListChanged !== undefined) nextInterest.toolsListChanged = filter.toolsListChanged;
      if (filter.promptsListChanged !== undefined) nextInterest.promptsListChanged = filter.promptsListChanged;
      if (filter.resourcesListChanged !== undefined) nextInterest.resourcesListChanged = filter.resourcesListChanged;
      await this.applyModernListenFilter(this.buildListenFilter(new Set(this.resourceSubscriptions), nextInterest));
      Object.assign(this.listChangedInterest, nextInterest);
    });
  }

  /** Listen for server-initiated notifications (e.g. resources/updated). */
  onNotification(handler: McpNotificationHandler): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  async listPrompts(options?: McpRequestOptions): Promise<McpPrompt[]> {
    return this.requestList<McpPrompt>("prompts/list", "prompts", options);
  }

  /**
   * Follow `nextCursor` until the server reports the last page. MCP list
   * endpoints are paginated, and silently keeping only the first page would
   * make tools/resources/prompts disappear on larger servers. Note: 2026-07-28
   * allows an empty-string cursor as a valid cursor, not end-of-results.
   */
  private async requestList<T>(
    method: string,
    key: string,
    options?: McpRequestOptions,
  ): Promise<T[]> {
    const items: T[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = await this.request(
        method,
        cursor === undefined ? undefined : { cursor },
        options,
      );
      const batch = (result as Record<string, unknown> | undefined)?.[key];
      if (!Array.isArray(batch)) throw new Error(`MCP ${method} response missing ${key} array`);
      items.push(...(batch as T[]));
      const next = (result as { nextCursor?: unknown } | undefined)?.nextCursor;
      if (next === undefined || next === null) return items;
      // Modern 2026-07-28 explicitly allows "" as a valid cursor (minor #17);
      // legacy servers used empty/undefined cursors loosely, keep legacy strict.
      if (typeof next !== "string" || (next.length === 0 && this.era !== "modern")) {
        throw new Error(`MCP ${method} response has invalid nextCursor`);
      }
      if (seenCursors.has(next)) {
        throw new Error(`MCP ${method} pagination repeated cursor "${next}"`);
      }
      seenCursors.add(next);
      cursor = next;
    }
    throw new Error(`MCP ${method} pagination exceeded ${MAX_LIST_PAGES} pages`);
  }

  async getPrompt(
    name: string,
    args?: unknown,
    options?: McpRequestOptions,
  ): Promise<McpGetPromptResult> {
    const result = await this.request(
      "prompts/get",
      { name, ...(args !== undefined ? { arguments: args } : {}) },
      options,
    );
    const messages = (result as { messages?: McpPromptMessage[] } | undefined)?.messages;
    if (!Array.isArray(messages)) throw new Error("MCP prompts/get response missing messages array");
    return result as McpGetPromptResult;
  }

  /**
   * Send one request. Legacy connections transparently re-initialize once on
   * HTTP 404 session expiry; modern stateless requests carry `_meta` on every
   * call, retry once on UnsupportedProtocolVersionError (-32022), and resolve
   * `input_required` MRTR rounds on tools/call, resources/read and prompts/get.
   */
  private async request(
    method: string,
    params?: unknown,
    options?: McpRequestOptions,
  ): Promise<unknown> {
    if (this.era === "modern") return this.requestModern(method, params, options);
    const generation = this.sessionGeneration;
    try {
      return await this.transport.request(method, params, options);
    } catch (error) {
      if (!(error instanceof McpHttpSessionExpiredError)) throw error;
      if (generation === this.sessionGeneration) {
        this.sessionGeneration += 1;
        await this.reconnect();
      } else if (this.reconnectPromise !== undefined) {
        await this.reconnectPromise;
      }
      return await this.transport.request(method, params, options);
    }
  }

  private async requestModern(
    method: string,
    params: unknown,
    options?: McpRequestOptions,
  ): Promise<unknown> {
    let currentParams: unknown = params;
    let versionRetries = 0;
    let mrtrRounds = 0;

    for (;;) {
      const wireParams = withModernMeta(
        currentParams,
        this.modernVersion,
        this.clientCapabilities,
        CLIENT_INFO,
      );
      let result: unknown;
      try {
        result = await this.transport.request(method, wireParams, options);
      } catch (error) {
        if (
          error instanceof McpRpcError &&
          error.code === MCP_ERROR_UNSUPPORTED_VERSION &&
          versionRetries < 1
        ) {
          const supported = supportedVersionsFromData(error.data);
          const mutual = selectMutualModernVersion(supported, this.modernVersion);
          if (mutual && mutual !== this.modernVersion) {
            versionRetries += 1;
            this.modernVersion = mutual;
            this.transport.setProtocolVersion?.(mutual);
            continue;
          }
        }
        throw error;
      }

      if (isRecord(result) && result.resultType === "input_required") {
        if (!MCP_MRTR_METHODS.has(method)) {
          throw new Error(`MCP server returned input_required for non-MRTR method "${method}"`);
        }
        if (mrtrRounds >= MAX_MRTR_ROUNDS) {
          throw new Error(`MCP MRTR exceeded ${MAX_MRTR_ROUNDS} rounds for "${method}"`);
        }
        mrtrRounds += 1;
        const inputResponses: Record<string, unknown> = {};
        const rawRequests = isRecord(result.inputRequests) ? result.inputRequests : {};
        for (const [key, entry] of Object.entries(rawRequests)) {
          if (!isRecord(entry) || typeof entry.method !== "string") {
            throw new Error(`MCP MRTR inputRequests["${key}"] is malformed`);
          }
          const ac = new AbortController();
          const onAbort = (): void => ac.abort(options?.signal?.reason);
          if (options?.signal?.aborted) onAbort();
          else options?.signal?.addEventListener("abort", onAbort, { once: true });
          let response: McpServerResponse;
          try {
            response = await this.handleServerRequest(
              {
                id: key,
                method: entry.method,
                ...(entry.params !== undefined ? { params: entry.params } : {}),
              },
              { signal: ac.signal },
            );
          } finally {
            options?.signal?.removeEventListener("abort", onAbort);
          }
          if ("error" in response) {
            throw new Error(
              `MCP MRTR input request "${entry.method}" could not be fulfilled: ${response.error.message}`,
            );
          }
          inputResponses[key] = response.result;
        }
        const nextParams = isRecord(currentParams) ? { ...currentParams } : {};
        delete nextParams._meta;
        if (Object.keys(inputResponses).length > 0) nextParams.inputResponses = inputResponses;
        else delete nextParams.inputResponses;
        // Spec MRTR #2: echo requestState verbatim if present, never include one
        // when the server omitted it. Spec MRTR #3: transport assigns a new id.
        if (typeof result.requestState === "string") nextParams.requestState = result.requestState;
        else delete nextParams.requestState;
        currentParams = nextParams;
        continue;
      }
      // Missing resultType from an earlier-protocol peer is treated as complete.
      return result;
    }
  }

  private reconnect(): Promise<void> {
    if (this.reconnectPromise === undefined) {
      this.reconnectPromise = (async () => {
        this._capabilities = {};
        await this.connect();
      })().finally(() => {
        this.reconnectPromise = undefined;
      });
    }
    return this.reconnectPromise;
  }

  /**
   * Restore desired resource subscriptions after a session is established
   * (initial connect or reconnect). Modern subscriptions use
   * `subscriptions/listen` with `notifications.resourceSubscriptions`; legacy
   * uses `resources/subscribe`. Failures keep URIs in the desired set.
   */
  private async restoreResourceSubscriptions(): Promise<void> {
    await this.loadPersistedSubscriptionsOnce();
    if (this.resourceSubscriptions.size === 0) return;
    const resources = this._capabilities.resources;
    if (
      typeof resources !== "object" ||
      resources === null ||
      (resources as { subscribe?: unknown }).subscribe !== true
    ) {
      return;
    }
    if (this.era === "modern") {
      try {
        await this.enqueueListenUpdate(() =>
          this.applyModernListenFilter(this.buildListenFilter(new Set(this.resourceSubscriptions))),
        );
      } catch {
        // Best effort on connect: desired URIs stay in the set for next reconnect.
      }
      return;
    }
    for (const uri of [...this.resourceSubscriptions]) {
      try {
        await this.transport.request("resources/subscribe", { uri });
      } catch {
        // Best effort; keep the desired subscription for the next reconnect.
      }
    }
  }

  private buildListenFilter(
    uris: ReadonlySet<string>,
    interest = this.listChangedInterest,
  ): McpListenFilter {
    return {
      ...(interest.toolsListChanged ? { toolsListChanged: true } : {}),
      ...(interest.promptsListChanged ? { promptsListChanged: true } : {}),
      ...(interest.resourcesListChanged ? { resourcesListChanged: true } : {}),
      ...(uris.size > 0 ? { resourceSubscriptions: [...uris].sort() } : {}),
    };
  }

  private enqueueListenUpdate<T>(task: () => Promise<T>): Promise<T> {
    const run = this.listenQueue.then(async () => {
      if (this.closed) throw new Error("MCP client is closed");
      return task();
    });
    this.listenQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Atomically move to the desired notification filter: open a replacement
   * `subscriptions/listen` stream and wait for its
   * `notifications/subscriptions/acknowledged` BEFORE closing the old stream,
   * so there is no gap with zero active subscription (spec allows concurrent
   * streams). If the server rejects or never acknowledges the new filter, the
   * old stream stays active and desired in-memory sets are unchanged.
   */
  private async applyModernListenFilter(nextFilter: McpListenFilter): Promise<void> {
    if (!this.transport.openRequestStream) {
      throw new Error("MCP transport does not support subscriptions/listen streams");
    }
    const nextKey = listenFilterKey(nextFilter);
    if (this.activeListen && this.activeListen.filterKey === nextKey) return;
    this.clearListenReconnectTimer();

    if (isEmptyListenFilter(nextFilter)) {
      const previous = this.activeListen;
      this.activeListen = undefined;
      if (previous) await previous.handle.close().catch(() => {});
      return;
    }

    const opened = await this.openAndAwaitListenAck(nextFilter);
    const previous = this.activeListen;
    this.activeListen = { handle: opened, filterKey: nextKey };
    this.listenReconnectAttempts = 0;
    if (previous) await previous.handle.close().catch(() => {});
  }

  private async openAndAwaitListenAck(filter: McpListenFilter): Promise<McpStreamHandle> {
    const openRequestStream = this.transport.openRequestStream?.bind(this.transport);
    if (!openRequestStream) throw new Error("MCP transport does not support subscriptions/listen");

    let requestId: JsonRpcId | undefined;
    let closedBeforeId = false;
    this.listenOpeningCount += 1;
    let handle: McpStreamHandle;
    try {
      handle = await openRequestStream(
        "subscriptions/listen",
        withModernMeta({ notifications: filter }, this.modernVersion, this.clientCapabilities, CLIENT_INFO),
        (err) => {
        if (requestId === undefined) {
          closedBeforeId = true;
          return;
        }
        this.handleListenStreamClosed(requestId, err);
      });
    } finally {
      this.listenOpeningCount -= 1;
    }
    requestId = handle.requestId;
    const key = streamKeyOf(handle.requestId);

    const earlyAck = this.earlyListenAcks.get(key);
    if (earlyAck !== undefined) {
      this.earlyListenAcks.delete(key);
      return handle;
    }
    if (closedBeforeId) {
      await handle.close().catch(() => {});
      throw new Error("MCP subscription stream closed before acknowledgment");
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.listenAckWaiters.delete(key);
          reject(new Error(`MCP subscriptions/listen not acknowledged within ${this.subscriptionAckTimeoutMs}ms`));
        }, this.subscriptionAckTimeoutMs);
        timer.unref?.();
        this.listenAckWaiters.set(key, {
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
          timer,
        });
      });
      return handle;
    } catch (err) {
      await handle.close().catch(() => {});
      throw err;
    }
  }

  private trackListenNotification(notification: McpNotification): void {
    if (notification.method !== "notifications/subscriptions/acknowledged") return;
    const id = subscriptionIdOf(notification);
    if (id === undefined) return;
    const key = streamKeyOf(id);
    const waiter = this.listenAckWaiters.get(key);
    if (waiter) {
      this.listenAckWaiters.delete(key);
      waiter.resolve(acknowledgedFilterOf(notification));
      return;
    }
    // Ack raced ahead of openRequestStream() resolution: buffer only while opening.
    if (this.listenOpeningCount > 0) {
      this.earlyListenAcks.set(key, acknowledgedFilterOf(notification));
    }
  }

  private handleListenStreamClosed(requestId: JsonRpcId, err?: Error): void {
    const key = streamKeyOf(requestId);
    const waiter = this.listenAckWaiters.get(key);
    if (waiter) {
      this.listenAckWaiters.delete(key);
      waiter.reject(err ?? new Error("MCP subscription stream closed before acknowledgment"));
      return;
    }
    if (
      this.activeListen &&
      streamKeyOf(this.activeListen.handle.requestId) === key
    ) {
      this.activeListen = undefined;
      if (this.closed) return;
      // Spec Subscriptions: a graceful completion response is a clean server
      // end (do not hot-loop reconnect against it); an abrupt drop or stream
      // error is unexpected and MAY be re-established after backoff. Desired
      // URIs stay in the set either way for future operations/reconnects.
      if (err === undefined) return;
      if (isEmptyListenFilter(this.buildListenFilter(this.resourceSubscriptions))) return;
      this.scheduleListenReconnect();
    }
  }

  private scheduleListenReconnect(): void {
    this.clearListenReconnectTimer();
    const generation = this.listenGeneration;
    const attempt = this.listenReconnectAttempts + 1;
    this.listenReconnectAttempts = attempt;
    const delay = Math.min(100 * 2 ** Math.min(attempt - 1, 5), 5_000);
    this.listenReconnectTimer = setTimeout(() => {
      this.listenReconnectTimer = undefined;
      if (this.closed || generation !== this.listenGeneration) return;
      void this.enqueueListenUpdate(async () => {
        if (this.closed || generation !== this.listenGeneration || this.activeListen) return;
        const filter = this.buildListenFilter(new Set(this.resourceSubscriptions));
        if (isEmptyListenFilter(filter)) return;
        try {
          await this.applyModernListenFilter(filter);
        } catch {
          if (!this.closed && generation === this.listenGeneration && !this.activeListen) {
            this.scheduleListenReconnect();
          }
        }
      }).catch(() => {
        // enqueueListenUpdate only rejects on closed client, which is terminal.
      });
    }, delay);
    this.listenReconnectTimer.unref?.();
  }

  private clearListenReconnectTimer(): void {
    if (this.listenReconnectTimer !== undefined) {
      clearTimeout(this.listenReconnectTimer);
      this.listenReconnectTimer = undefined;
    }
  }

  async complete(
    ref: McpCompletionReference,
    argument: McpCompletionArgument,
    contextArguments?: Record<string, string>,
    options?: McpRequestOptions,
  ): Promise<McpCompletionResult> {
    const params: Record<string, unknown> = { ref, argument };
    if (contextArguments !== undefined && Object.keys(contextArguments).length > 0) {
      params.context = { arguments: contextArguments };
    }
    const result = (await this.request("completion/complete", params, options)) as
      | { completion?: { values?: unknown; total?: unknown; hasMore?: unknown } }
      | undefined;
    const completion = result?.completion;
    if (!completion || !Array.isArray(completion.values)) {
      throw new Error("MCP completion/complete response missing completion.values array");
    }
    if (!completion.values.every((value) => typeof value === "string")) {
      throw new Error("MCP completion/complete completion.values must contain strings");
    }
    const out: McpCompletionResult = { values: completion.values as string[] };
    if (typeof completion.total === "number") out.total = completion.total;
    if (typeof completion.hasMore === "boolean") out.hasMore = completion.hasMore;
    return out;
  }

  /** Send an MCP ping request (legacy only; `ping` was removed in 2026-07-28). */
  async ping(options?: McpRequestOptions): Promise<void> {
    if (this.era === "modern") {
      throw new Error("MCP ping was removed in protocol 2026-07-28; use server/discover or a normal request instead");
    }
    const result = await this.request("ping", undefined, options);
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
      throw new Error("MCP ping response missing result object");
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.listenGeneration += 1;
    this.clearListenReconnectTimer();
    for (const waiter of this.listenAckWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("MCP client closed"));
    }
    this.listenAckWaiters.clear();
    this.earlyListenAcks.clear();
    this.activeListen = undefined;
    await this.transport.close();
  }
}
