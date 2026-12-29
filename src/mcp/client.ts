import type {
  McpCallToolResult,
  McpGetPromptResult,
  McpInitializeResult,
  McpPrompt,
  McpPromptMessage,
  McpResource,
  McpResourceContent,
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

export interface McpClientOptions {
  /** Version sent in `initialize`; defaults to PROTOCOL_VERSION. */
  preferredProtocolVersion?: string;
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
  }

  /** Capabilities the server advertised during initialize (empty before connect). */
  get capabilities(): McpServerCapabilities {
    return this._capabilities;
  }

  async connect(): Promise<McpInitializeResult> {
    await this.transport.start();
    const raw = await this.transport.request("initialize", {
      protocolVersion: this.preferredProtocolVersion,
      capabilities: {},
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
    return {
      protocolVersion: serverVersion,
      capabilities: this._capabilities,
      serverInfo: info,
      ...(result?.instructions !== undefined ? { instructions: result.instructions } : {}),
    };
  }

  async listTools(): Promise<McpTool[]> {
    const result = await this.transport.request("tools/list");
    const tools = (result as { tools?: McpTool[] } | undefined)?.tools;
    if (!Array.isArray(tools)) throw new Error("MCP tools/list response missing tools array");
    return tools;
  }

  async callTool(name: string, args: unknown): Promise<McpCallToolResult> {
    const result = await this.transport.request("tools/call", { name, arguments: args });
    return result as McpCallToolResult;
  }

  async listResources(): Promise<McpResource[]> {
    const result = await this.transport.request("resources/list");
    const resources = (result as { resources?: McpResource[] } | undefined)?.resources;
    if (!Array.isArray(resources)) throw new Error("MCP resources/list response missing resources array");
    return resources;
  }

  async readResource(uri: string): Promise<McpResourceContent[]> {
    const result = await this.transport.request("resources/read", { uri });
    const contents = (result as { contents?: McpResourceContent[] } | undefined)?.contents;
    if (!Array.isArray(contents)) throw new Error("MCP resources/read response missing contents array");
    return contents;
  }

  async listPrompts(): Promise<McpPrompt[]> {
    const result = await this.transport.request("prompts/list");
    const prompts = (result as { prompts?: McpPrompt[] } | undefined)?.prompts;
    if (!Array.isArray(prompts)) throw new Error("MCP prompts/list response missing prompts array");
    return prompts;
  }

  async getPrompt(name: string, args?: unknown): Promise<McpGetPromptResult> {
    const result = await this.transport.request("prompts/get", { name, ...(args !== undefined ? { arguments: args } : {}) });
    const messages = (result as { messages?: McpPromptMessage[] } | undefined)?.messages;
    if (!Array.isArray(messages)) throw new Error("MCP prompts/get response missing messages array");
    return result as McpGetPromptResult;
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}
