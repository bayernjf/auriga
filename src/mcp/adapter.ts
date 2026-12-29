import type { Tool, ToolContext, ToolResult } from "../types.js";
import type { PluginHost } from "../plugin/types.js";
import type { McpClient } from "./client.js";
import { redactSecrets } from "./redact.js";
import { validateJsonSchema } from "./schema.js";
import type {
  McpCallToolResult,
  McpCompletionReference,
  McpCompletionResult,
  McpPrompt,
  McpPromptMessage,
  McpRequestOptions,
  McpResource,
  McpResourceContent,
  McpResourceTemplate,
  McpTool,
} from "./types.js";

/**
 * Adapt an MCP tool (advertised by tools/list) into an auriga Tool. The
 * inputSchema is already a JSON Schema, so it passes through unchanged
 * (ADR-0006 — same shape, no private dialect).
 */
export function mcpToolToAurigaTool(
  mcpTool: McpTool,
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): Tool {
  return {
    name: mcpToolName(serverName, mcpTool.name),
    // The server name leads, so a client can tell where a tool came from.
    description: mcpTool.description ? `${serverName}: ${mcpTool.description}` : serverName,
    inputSchema: mcpTool.inputSchema,
    // The MCP transport owns the request timeout; do not impose a second cap.
    timeoutMs: 0,
    async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
      try {
        const raw = await client.callTool(mcpTool.name, input, requestOptions(ctx));
        const result = mcpResultToToolResult(raw);
        if (!raw.isError && mcpTool.outputSchema !== undefined) {
          if (raw.structuredContent === undefined) {
            return scrub(
              {
                ...result,
                ok: false,
                error: `MCP tool "${mcpTool.name}" declared outputSchema but returned no structuredContent`,
              },
              secrets,
            );
          }
          const problem = validateJsonSchema(mcpTool.outputSchema, raw.structuredContent);
          if (problem) {
            return scrub(
              {
                ...result,
                ok: false,
                error: `MCP tool "${mcpTool.name}" structuredContent does not match outputSchema: ${problem}`,
              },
              secrets,
            );
          }
        }
        return scrub(result, secrets);
      } catch (e) {
        return {
          ok: false,
          output: "",
          truncated: false,
          error: redactSecrets((e as Error).message, secrets),
        };
      }
    },
  };
}

/** The registered name of an MCP tool: namespaced, so servers cannot collide. */
export function mcpToolName(serverName: string, toolName: string): string {
  return `mcp__${serverName}__${toolName}`;
}

/** Tool output reaches the model, so a server that echoes its credentials is scrubbed here. */
function scrub(result: ToolResult, secrets: readonly string[]): ToolResult {
  if (secrets.length === 0) return result;
  return {
    ...result,
    output: redactSecrets(result.output, secrets),
    ...(result.error !== undefined ? { error: redactSecrets(result.error, secrets) } : {}),
  };
}

/**
 * Convert an MCP tools/call result into an auriga ToolResult. Text content
 * wins because 2025-06-18 servers are expected to include the serialized JSON
 * there for backwards compatibility; when a server returns only structured
 * content, expose that JSON instead of an empty tool result.
 */
export function mcpResultToToolResult(result: McpCallToolResult): ToolResult {
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("");
  const structured =
    result.structuredContent !== null &&
    typeof result.structuredContent === "object" &&
    !Array.isArray(result.structuredContent)
      ? JSON.stringify(result.structuredContent)
      : "";
  const output = text.length > 0 ? text : structured;
  if (result.isError) {
    return { ok: false, output, truncated: false, error: output };
  }
  return { ok: true, output, truncated: false };
}

/**
 * Register or refresh every listed MCP tool; returns how many names were newly
 * added. `ownedNames` tracks names this server actually registered so a later
 * refresh can replace their definitions and unregister tools the server
 * removed without touching built-ins or names it never owned.
 */
export function registerMcpTools(
  host: PluginHost,
  tools: McpTool[],
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
  ownedNames: Set<string> = new Set(),
): number {
  let registered = 0;
  const desired = new Set<string>();
  for (const tool of tools) {
    const name = mcpToolName(serverName, tool.name);
    desired.add(name);
    const owned = ownedNames.has(name);
    // A built-in keeps its name: an MCP tool never shadows what is already there.
    if (!owned && host.hasTool?.(name)) continue;
    host.registerTool(mcpToolToAurigaTool(tool, client, serverName, secrets));
    if (!owned) {
      ownedNames.add(name);
      registered += 1;
    }
  }
  for (const name of [...ownedNames]) {
    if (desired.has(name)) continue;
    if (host.unregisterTool?.(name)) ownedNames.delete(name);
  }
  return registered;
}

/**
 * The resource- and prompt-discovery tools for one server. They are read-only
 * (D0) and only registered when the server advertises the matching capability.
 */
export function mcpResourceTools(client: McpClient, serverName: string, secrets: readonly string[] = []): Tool[] {
  return [
    {
      name: mcpToolName(serverName, "list_resources"),
      description: `${serverName}: list the resources this MCP server exposes`,
      inputSchema: { type: "object", properties: {} },
      dangerLevel: 0,
      timeoutMs: 0,
      async execute(_input: unknown, ctx: ToolContext): Promise<ToolResult> {
        return runScrubbed(
          async () => formatResourceList(await client.listResources(requestOptions(ctx))),
          secrets,
        );
      },
    },
    {
      name: mcpToolName(serverName, "list_resource_templates"),
      description: `${serverName}: list the parameterized resource templates this MCP server exposes`,
      inputSchema: { type: "object", properties: {} },
      dangerLevel: 0,
      timeoutMs: 0,
      async execute(_input: unknown, ctx: ToolContext): Promise<ToolResult> {
        return runScrubbed(
          async () =>
            formatResourceTemplateList(await client.listResourceTemplates(requestOptions(ctx))),
          secrets,
        );
      },
    },
    {
      name: mcpToolName(serverName, "read_resource"),
      description: `${serverName}: read a resource by its URI`,
      inputSchema: {
        type: "object",
        properties: { uri: { type: "string", description: "Resource URI to read." } },
        required: ["uri"],
      },
      dangerLevel: 0,
      timeoutMs: 0,
      async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
        const uri = (input as { uri?: unknown } | undefined)?.uri;
        if (typeof uri !== "string" || uri.length === 0) {
          return { ok: false, output: "", truncated: false, error: "uri must be a non-empty string" };
        }
        return runScrubbed(
          async () => formatResourceContents(await client.readResource(uri, requestOptions(ctx))),
          secrets,
        );
      },
    },
  ];
}

export function mcpPromptTools(client: McpClient, serverName: string, secrets: readonly string[] = []): Tool[] {
  return [
    {
      name: mcpToolName(serverName, "list_prompts"),
      description: `${serverName}: list the prompt templates this MCP server exposes`,
      inputSchema: { type: "object", properties: {} },
      dangerLevel: 0,
      timeoutMs: 0,
      async execute(_input: unknown, ctx: ToolContext): Promise<ToolResult> {
        return runScrubbed(
          async () => formatPromptList(await client.listPrompts(requestOptions(ctx))),
          secrets,
        );
      },
    },
    {
      name: mcpToolName(serverName, "get_prompt"),
      description: `${serverName}: render a prompt template by name (optionally with arguments)`,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Prompt name to render." },
          arguments: { type: "object", description: "Optional prompt arguments." },
        },
        required: ["name"],
      },
      dangerLevel: 0,
      timeoutMs: 0,
      async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
        const raw = input as { name?: unknown; arguments?: unknown } | undefined;
        const name = raw?.name;
        if (typeof name !== "string" || name.length === 0) {
          return { ok: false, output: "", truncated: false, error: "name must be a non-empty string" };
        }
        return runScrubbed(
          async () =>
            formatPromptMessages(
              (await client.getPrompt(name, raw?.arguments, requestOptions(ctx))).messages,
            ),
          secrets,
        );
      },
    },
  ];
}

export function mcpCompletionTools(client: McpClient, serverName: string, secrets: readonly string[] = []): Tool[] {
  return [
    {
      name: mcpToolName(serverName, "complete_argument"),
      description: `${serverName}: suggest completion values for a prompt or resource-template argument`,
      inputSchema: {
        type: "object",
        properties: {
          refType: {
            type: "string",
            enum: ["prompt", "resource"],
            description: "Whether the argument belongs to a prompt or a resource template.",
          },
          name: { type: "string", description: "Prompt name when refType is prompt." },
          uri: { type: "string", description: "Resource URI template when refType is resource." },
          argumentName: { type: "string", description: "Argument name to complete." },
          argumentValue: { type: "string", description: "Current partial argument value." },
          context: {
            type: "object",
            description: "Previously resolved argument values.",
            additionalProperties: { type: "string" },
          },
        },
        required: ["refType", "argumentName", "argumentValue"],
      },
      dangerLevel: 0,
      timeoutMs: 0,
      async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
        const raw = input as
          | {
              refType?: unknown;
              name?: unknown;
              uri?: unknown;
              argumentName?: unknown;
              argumentValue?: unknown;
              context?: unknown;
            }
          | undefined;
        const refType = raw?.refType;
        if (refType !== "prompt" && refType !== "resource") {
          return { ok: false, output: "", truncated: false, error: 'refType must be "prompt" or "resource"' };
        }
        const argumentName = raw?.argumentName;
        if (typeof argumentName !== "string" || argumentName.length === 0) {
          return { ok: false, output: "", truncated: false, error: "argumentName must be a non-empty string" };
        }
        const argumentValue = raw?.argumentValue;
        if (typeof argumentValue !== "string") {
          return { ok: false, output: "", truncated: false, error: "argumentValue must be a string" };
        }
        let ref: McpCompletionReference;
        if (refType === "prompt") {
          const name = raw?.name;
          if (typeof name !== "string" || name.length === 0) {
            return { ok: false, output: "", truncated: false, error: "name must be a non-empty string when refType is prompt" };
          }
          ref = { type: "ref/prompt", name };
        } else {
          const uri = raw?.uri;
          if (typeof uri !== "string" || uri.length === 0) {
            return { ok: false, output: "", truncated: false, error: "uri must be a non-empty string when refType is resource" };
          }
          ref = { type: "ref/resource", uri };
        }
        let contextArguments: Record<string, string> | undefined;
        if (raw?.context !== undefined) {
          if (typeof raw.context !== "object" || raw.context === null || Array.isArray(raw.context)) {
            return { ok: false, output: "", truncated: false, error: "context must be an object mapping argument names to strings" };
          }
          const entries = Object.entries(raw.context as Record<string, unknown>);
          if (!entries.every(([, value]) => typeof value === "string")) {
            return { ok: false, output: "", truncated: false, error: "context values must be strings" };
          }
          contextArguments = Object.fromEntries(entries as Array<[string, string]>);
        }
        return runScrubbed(
          async () =>
            formatCompletionResult(
              await client.complete(
                ref,
                { name: argumentName, value: argumentValue },
                contextArguments,
                requestOptions(ctx),
              ),
            ),
          secrets,
        );
      },
    },
  ];
}

export function mcpResourceSubscriptionTools(
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): Tool[] {
  const makeTool = (action: "subscribe" | "unsubscribe", description: string): Tool => ({
    name: mcpToolName(serverName, `${action}_resource`),
    description: `${serverName}: ${description}`,
    inputSchema: {
      type: "object",
      properties: { uri: { type: "string", description: `Resource URI to ${action}.` } },
      required: ["uri"],
    },
    dangerLevel: 0,
    timeoutMs: 0,
    async execute(input: unknown, ctx: ToolContext): Promise<ToolResult> {
      const uri = (input as { uri?: unknown } | undefined)?.uri;
      if (typeof uri !== "string" || uri.length === 0) {
        return { ok: false, output: "", truncated: false, error: "uri must be a non-empty string" };
      }
      return runScrubbed(async () => {
        if (action === "subscribe") await client.subscribeResource(uri, requestOptions(ctx));
        else await client.unsubscribeResource(uri, requestOptions(ctx));
        return `(${action === "subscribe" ? "subscribed" : "unsubscribed"} ${uri})`;
      }, secrets);
    },
  });
  return [
    makeTool("subscribe", "subscribe to update notifications for a resource URI"),
    makeTool("unsubscribe", "stop update notifications for a resource URI"),
  ];
}

/** Register resource-discovery tools; returns how many were actually added. */
export function registerMcpResources(
  host: PluginHost,
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): number {
  let registered = 0;
  for (const tool of mcpResourceTools(client, serverName, secrets)) {
    if (host.hasTool?.(tool.name)) continue;
    host.registerTool(tool);
    registered += 1;
  }
  return registered;
}

/** Register prompt-discovery tools; returns how many were actually added. */
export function registerMcpPrompts(
  host: PluginHost,
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): number {
  let registered = 0;
  for (const tool of mcpPromptTools(client, serverName, secrets)) {
    if (host.hasTool?.(tool.name)) continue;
    host.registerTool(tool);
    registered += 1;
  }
  return registered;
}

/** Register resource subscription tools; returns how many were actually added. */
export function registerMcpResourceSubscriptions(
  host: PluginHost,
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): number {
  let registered = 0;
  for (const tool of mcpResourceSubscriptionTools(client, serverName, secrets)) {
    if (host.hasTool?.(tool.name)) continue;
    host.registerTool(tool);
    registered += 1;
  }
  return registered;
}

/** Register argument-completion tools; returns how many were actually added. */
export function registerMcpCompletions(
  host: PluginHost,
  client: McpClient,
  serverName: string,
  secrets: readonly string[] = [],
): number {
  let registered = 0;
  for (const tool of mcpCompletionTools(client, serverName, secrets)) {
    if (host.hasTool?.(tool.name)) continue;
    host.registerTool(tool);
    registered += 1;
  }
  return registered;
}

/** Forward the tool's abort signal to the MCP client when the executor supplies one. */
function requestOptions(ctx: ToolContext | undefined): McpRequestOptions | undefined {
  return ctx?.signal ? { signal: ctx.signal } : undefined;
}

/** Wrap a read-only MCP call into a ToolResult, scrubbing credentials on failure. */
async function runScrubbed(fn: () => Promise<string>, secrets: readonly string[]): Promise<ToolResult> {
  try {
    return { ok: true, output: await fn(), truncated: false };
  } catch (e) {
    return {
      ok: false,
      output: "",
      truncated: false,
      error: redactSecrets((e as Error).message, secrets),
    };
  }
}

function formatResourceList(resources: McpResource[]): string {
  if (resources.length === 0) return "(no resources)";
  return resources
    .map((r) => `${r.uri}\t${r.name}${r.description ? `\t${r.description}` : ""}`)
    .join("\n");
}

function formatResourceTemplateList(templates: McpResourceTemplate[]): string {
  if (templates.length === 0) return "(no resource templates)";
  return templates
    .map((t) => `${t.uriTemplate}\t${t.name}${t.description ? `\t${t.description}` : ""}`)
    .join("\n");
}

function formatResourceContents(contents: McpResourceContent[]): string {
  if (contents.length === 0) return "(empty resource)";
  return contents
    .map((c) => {
      if (typeof c.text === "string") return c.text;
      if (typeof c.blob === "string") {
        return `[binary resource: ${c.mimeType ?? "application/octet-stream"}, ${c.blob.length} base64 chars]`;
      }
      return "";
    })
    .join("\n");
}

function formatPromptList(prompts: McpPrompt[]): string {
  if (prompts.length === 0) return "(no prompts)";
  return prompts.map((p) => `${p.name}${p.description ? `\t${p.description}` : ""}`).join("\n");
}

function formatPromptMessages(messages: McpPromptMessage[]): string {
  return messages.map((m) => `[${m.role}] ${formatPromptContent(m.content)}`).join("\n");
}

function formatCompletionResult(result: McpCompletionResult): string {
  if (result.values.length === 0 && !result.hasMore) return "(no completions)";
  const lines = [...result.values];
  if (result.hasMore) {
    const total = result.total !== undefined ? `; total ${result.total}` : "";
    lines.push(`(more completions available${total})`);
  }
  return lines.join("\n");
}

function formatPromptContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object") {
    const c = content as {
      type?: unknown;
      text?: unknown;
      mimeType?: unknown;
      resource?: { uri?: unknown };
    };
    if (c.type === "text" && typeof c.text === "string") return c.text;
    if (c.type === "image") return `[image ${typeof c.mimeType === "string" ? c.mimeType : "unknown"}]`;
    if (c.type === "audio") return `[audio ${typeof c.mimeType === "string" ? c.mimeType : "unknown"}]`;
    if (c.type === "resource") {
      const uri = c.resource && typeof c.resource === "object" ? c.resource.uri : undefined;
      return `[resource ${typeof uri === "string" ? uri : "unknown"}]`;
    }
  }
  return typeof content === "string" ? content : JSON.stringify(content);
}
