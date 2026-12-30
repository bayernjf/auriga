import { McpHttpSessionExpiredError } from "./http.js";
import type {
  McpCallToolResult,
  McpCompletionArgument,
  McpCompletionReference,
  McpCompletionResult,
  McpGetPromptResult,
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
  McpServerCapabilities,
  McpTool,
} from "./types.js";
import type { McpTransport } from "./stdio.js";

export const LEGACY_PROTOCOL_VERSION = "2024-11-05";
export const STREAMABLE_HTTP_PROTOCOL_VERSION = "2025-03-26";

/**
 * Preferred revision for stdio and Streamable HTTP. Legacy HTTP+SSE stays on
 * 2024-11-05, the only revision that defined that transport.
 */
export const PROTOCOL_VERSION = "2025-06-18";

/**
 * Handshake-era revisions this client can actually speak. A server that
 * negotiates a version outside this set is refused, because continuing would
 * mean guessing at a wire shape the client does not implement.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  LEGACY_PROTOCOL_VERSION,
  STREAMABLE_HTTP_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
]);

/** Safety cap against a server that never stops returning a next cursor. */
const MAX_LIST_PAGES = 1000;

export interface McpClientOptions {
  /** Version sent in `initialize`; defaults to PROTOCOL_VERSION. */
  preferredProtocolVersion?: string;
  /** Filesystem roots advertised to the server (MCP `roots/list`). */
  roots?: readonly McpRoot[];
}

/** initialize returned a protocol version this client cannot speak. */
export class McpVersionError extends Error {
  constructor(public readonly serverVersion: string) {
    super(
      `MCP server speaks protocol version "${serverVersion}", ` +
        `but auriga only supports ${[...SUPPORTED_PROTOCOL_VERSIONS].join(", ")}`,
    );
    this.name = "McpVersionError";
  }
}

/**
 * MCP client over a transport, covering the tools subset (plus resources and
 * prompts): initialize handshake with version negotiation, tools/list,
 * tools/call, resources/list+read, prompts/list+get.
 */
export class McpClient {
  private transport: McpTransport;
  private _capabilities: McpServerCapabilities = {};
  private preferredProtocolVersion: string;
  private reconnectPromise: Promise<void> | undefined;
  private sessionGeneration = 0;
  private readonly resourceSubscriptions = new Set<string>();
  private readonly roots: McpRoot[] | undefined;
  private readonly notificationHandlers = new Set<McpNotificationHandler>();
  private serverRequestHandler?: McpServerRequestHandler;

  constructor(transport: McpTransport, options: McpClientOptions = {}) {
    this.transport = transport;
    const preferred =
      options.preferredProtocolVersion ?? transport.defaultProtocolVersion ?? PROTOCOL_VERSION;
    if (!SUPPORTED_PROTOCOL_VERSIONS.has(preferred)) {
      throw new Error(
        `MCP client cannot offer protocol version "${preferred}"; supported: ${[...SUPPORTED_PROTOCOL_VERSIONS].join(", ")}`,
      );
    }
    this.preferredProtocolVersion = preferred;
    this.roots = options.roots?.map((root) => ({ ...root }));
    this.transport.setNotificationHandler?.((notification) => {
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

  /** Take over non-ping server-initiated requests (e.g. roots/list, sampling). */
  setRequestHandler(handler: McpServerRequestHandler): void {
    this.serverRequestHandler = handler;
  }

  private async handleServerRequest(
    request: McpServerRequest,
    context: McpServerRequestContext,
  ): Promise<McpServerResponse> {
    if (request.method === "ping") return { result: {} };
    if (request.method === "roots/list" && this.roots !== undefined) {
      return { result: { roots: this.roots.map((root) => ({ ...root })) } };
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

  /** Capabilities the server advertised during initialize (empty before connect). */
  get capabilities(): McpServerCapabilities {
    return this._capabilities;
  }

  async connect(): Promise<McpInitializeResult> {
    await this.transport.start();
    const raw = await this.transport.request("initialize", {
      protocolVersion: this.preferredProtocolVersion,
      capabilities: this.roots !== undefined ? { roots: {} } : {},
      clientInfo: { name: "auriga", version: "0.1.0" },
    });
    const result = raw as Partial<McpInitializeResult> | undefined;
    const info = result?.serverInfo;
    if (!info) throw new Error("MCP initialize response missing serverInfo");

    // Version negotiation: the server answers with the version it will use. It
    // must be one auriga implements, or the connection is meaningless (and any
    // later parse would silently misinterpret the wire format).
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
    return {
      protocolVersion: serverVersion,
      capabilities: this._capabilities,
      serverInfo: info,
      ...(result?.instructions !== undefined ? { instructions: result.instructions } : {}),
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

  async subscribeResource(uri: string, options?: McpRequestOptions): Promise<void> {
    await this.request("resources/subscribe", { uri }, options);
    this.resourceSubscriptions.add(uri);
  }

  async unsubscribeResource(uri: string, options?: McpRequestOptions): Promise<void> {
    await this.request("resources/unsubscribe", { uri }, options);
    this.resourceSubscriptions.delete(uri);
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
   * make tools/resources/prompts disappear on larger servers.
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
      if (typeof next !== "string" || next.length === 0) {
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
   * Send one request, transparently starting a fresh MCP session once when
   * an HTTP session expires (404 on a request carrying Mcp-Session-Id). The
   * original request is retried at most once after re-initialization.
   */
  private async request(
    method: string,
    params?: unknown,
    options?: McpRequestOptions,
  ): Promise<unknown> {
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

  private reconnect(): Promise<void> {
    if (this.reconnectPromise === undefined) {
      this.reconnectPromise = (async () => {
        this._capabilities = {};
        await this.connect();
        await this.restoreResourceSubscriptions();
      })().finally(() => {
        this.reconnectPromise = undefined;
      });
    }
    return this.reconnectPromise;
  }

  /**
   * Re-subscribe desired resources after a fresh session; failures leave the
   * URI in the set so the next reconnect can try again.
   */
  private async restoreResourceSubscriptions(): Promise<void> {
    const resources = this._capabilities.resources;
    if (
      typeof resources !== "object" ||
      resources === null ||
      (resources as { subscribe?: unknown }).subscribe !== true
    ) {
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

  /**
   * Ask the server for argument autocompletion values for a prompt or a
   * resource template (MCP completion/complete). Context arguments are sent
   * as `context.arguments` only when at least one is provided.
   */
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

  /** Send an MCP ping request; a healthy server answers with an empty result object. */
  async ping(options?: McpRequestOptions): Promise<void> {
    const result = await this.request("ping", undefined, options);
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
      throw new Error("MCP ping response missing result object");
    }
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}
