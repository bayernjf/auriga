import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PluginHost } from "../plugin/types.js";
import { McpClient } from "./client.js";
import { StdioMcpTransport, type McpTransport } from "./stdio.js";
import { StreamableHttpMcpTransport } from "./http.js";
import { SseMcpTransport } from "./sse.js";
import {
  registerMcpCompletions,
  registerMcpPrompts,
  registerMcpResourceSubscriptions,
  registerMcpResources,
  registerMcpTools,
} from "./adapter.js";
import { assertMcpServerName, McpConfigError } from "./config.js";
import { redactSecrets } from "./redact.js";
import {
  createFileMcpSubscriptionStore,
  defaultMcpSubscriptionFile,
  mcpSubscriptionServerKey,
} from "./subscription-store.js";
import type { McpRoot, McpSamplingHandler, McpServerInfo } from "./types.js";

/** One stdio MCP server: the command is an executable, never a shell line. */
export interface McpStdioSpec {
  name: string;
  command: string;
  args?: string[];
  /** Credentials for the child, merged over the process environment. */
  env?: Record<string, string>;
  /** Per-request timeout in milliseconds (default 30s). */
  timeoutMs?: number;
  /** Filesystem roots advertised to this server through MCP `roots/list`. */
  roots?: McpRoot[];
  /** Preferred MCP revision, e.g. "2026-07-28" for stateless with dual-era fallback. */
  protocolVersion?: string;
  /** Persist resource subscriptions across process restarts (default: off for direct load, on via connectMcpServers). */
  persistSubscriptions?: boolean;
  /** Custom path to the subscription JSON store; setting it opts persistence in. */
  subscriptionFile?: string;
}

/** One HTTP-based MCP server: Streamable HTTP (default) or legacy SSE. */
export interface McpHttpSpec {
  name: string;
  url: string;
  /** Request headers; values may carry credentials and are redacted like env. */
  headers?: Record<string, string>;
  /** Omit (or "http") for Streamable HTTP; "sse" selects the legacy 2024-11-05 transport. */
  transport?: "http" | "sse";
  /** Per-request timeout in milliseconds (default 30s). */
  timeoutMs?: number;
  /** Filesystem roots advertised to this server through MCP `roots/list`. */
  roots?: McpRoot[];
  /** Preferred MCP revision, e.g. "2026-07-28" for stateless with dual-era fallback. */
  protocolVersion?: string;
  /** Persist resource subscriptions across process restarts (default: off for direct load, on via connectMcpServers). */
  persistSubscriptions?: boolean;
  /** Custom path to the subscription JSON store; setting it opts persistence in. */
  subscriptionFile?: string;
}

export type McpServerSpec = McpStdioSpec | McpHttpSpec;

/** Result of loading one MCP server into a host. */
export interface LoadedMcpServer {
  name: string;
  serverInfo: McpServerInfo;
  /** Tools actually registered; a name that is already taken is left alone. */
  toolCount: number;
  client: McpClient;
}

function isHttpSpec(spec: McpServerSpec): spec is McpHttpSpec {
  return "url" in spec;
}

/** Header values are credentials for an HTTP server, exactly like env is for stdio. */
function specSecrets(spec: McpServerSpec): string[] {
  return isHttpSpec(spec) ? Object.values(spec.headers ?? {}) : Object.values(spec.env ?? {});
}

function makeTransport(spec: McpServerSpec): McpTransport {
  if (isHttpSpec(spec)) {
    const options = spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {};
    return spec.transport === "sse"
      ? new SseMcpTransport(spec.url, spec.headers, options)
      : new StreamableHttpMcpTransport(spec.url, spec.headers, options);
  }
  if (spec.command.length === 0) {
    throw new McpConfigError(`MCP server "${spec.name}" needs a command`);
  }
  return new StdioMcpTransport(
    spec.command,
    spec.args ?? [],
    spec.env,
    spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {},
  );
}

/**
 * Connect to an MCP server (stdio, Streamable HTTP or legacy SSE), list its tools and
 * register them into the host under the same Tool abstraction used by built-ins
 * and plugins. Tools land as `mcp__<server>__<tool>` so two servers cannot
 * collide, and an already-registered name is never shadowed (design §9.3).
 */
export async function loadMcpServer(
  host: PluginHost,
  spec: McpServerSpec,
  options: { sampling?: McpSamplingHandler } = {},
): Promise<LoadedMcpServer> {
  assertMcpServerName(spec.name);
  const secrets = specSecrets(spec);
  const wantStore =
    spec.persistSubscriptions === true ||
    (spec.persistSubscriptions !== false && spec.subscriptionFile !== undefined);
  const subscriptionStore = wantStore
    ? createFileMcpSubscriptionStore(spec.subscriptionFile ?? defaultMcpSubscriptionFile())
    : undefined;
  const subscriptionServerKey = wantStore ? mcpSubscriptionServerKey(spec) : undefined;
  const client = new McpClient(makeTransport(spec), {
    ...(spec.roots !== undefined ? { roots: spec.roots } : {}),
    ...(spec.protocolVersion !== undefined ? { preferredProtocolVersion: spec.protocolVersion } : {}),
    ...(options.sampling !== undefined ? { sampling: options.sampling } : {}),
    ...(subscriptionStore !== undefined && subscriptionServerKey !== undefined
      ? { subscriptionStore, subscriptionServerKey }
      : {}),
  });
  try {
    const init = await client.connect();
    const tools = await client.listTools();
    const ownedToolNames = new Set<string>();
    let toolCount = registerMcpTools(host, tools, client, spec.name, secrets, ownedToolNames);
    let refreshInFlight = false;
    let refreshQueued = false;
    client.onNotification((notification) => {
      if (notification.method !== "notifications/tools/list_changed") return;
      if (refreshInFlight) {
        refreshQueued = true;
        return;
      }
      refreshInFlight = true;
      void (async () => {
        try {
          do {
            refreshQueued = false;
            try {
              const refreshed = await client.listTools();
              registerMcpTools(host, refreshed, client, spec.name, secrets, ownedToolNames);
            } catch {
              // Keep the last good tool set if a refresh list call fails.
            }
          } while (refreshQueued);
        } finally {
          refreshInFlight = false;
        }
      })();
    });
    if (client.isModernProtocol) {
      // Modern servers only deliver change notifications through a
      // subscriptions/listen filter; opt in to tools/list_changed on the
      // client's shared listen stream (best effort, ack-checked subset).
      await client.setListChangedSubscriptions({ toolsListChanged: true }).catch(() => {});
    }
    // Resources and prompts are only surfaced when the server advertises the
    // matching capability, so an unsupported method never becomes a tool the
    // model could call into a protocol error.
    if (init.capabilities.resources) {
      toolCount += registerMcpResources(host, client, spec.name, secrets);
      const resources = init.capabilities.resources;
      if (
        typeof resources === "object" &&
        resources !== null &&
        (resources as { subscribe?: unknown }).subscribe === true
      ) {
        toolCount += registerMcpResourceSubscriptions(host, client, spec.name, secrets);
      }
    }
    if (init.capabilities.prompts) toolCount += registerMcpPrompts(host, client, spec.name, secrets);
    if (init.capabilities.completions) toolCount += registerMcpCompletions(host, client, spec.name, secrets);
    return { name: spec.name, serverInfo: init.serverInfo, toolCount, client };
  } catch (err) {
    // A half-started server must not outlive the failure, and its message may
    // quote the environment or headers it was given.
    await client.close().catch(() => {});
    throw new Error(redactSecrets(err instanceof Error ? err.message : String(err), secrets));
  }
}

/**
 * Connect a set of servers into one host. A server that fails to start is
 * reported on stderr and skipped: the session stays usable without it, and the
 * reason never travels as an update, an error or model context (design §7.5).
 */
export async function connectMcpServers(
  host: PluginHost,
  specs: readonly McpServerSpec[],
  defaultRoots?: readonly McpRoot[],
  options: { sampling?: McpSamplingHandler } = {},
): Promise<McpClient[]> {
  const clients: McpClient[] = [];
  for (const spec of specs) {
    try {
      const effectiveSpec: McpServerSpec = {
        ...spec,
        persistSubscriptions: spec.persistSubscriptions ?? true,
        ...(spec.roots === undefined && defaultRoots !== undefined ? { roots: [...defaultRoots] } : {}),
      };
      clients.push((await loadMcpServer(host, effectiveSpec, options)).client);
    } catch (err) {
      process.stderr.write(`[mcp] ${spec.name} failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return clients;
}

/** A single file root for the session's working directory. */
export function mcpRootsForCwd(cwd: string): McpRoot[] {
  const absolute = resolve(cwd);
  return [{ uri: pathToFileURL(absolute).href, name: basename(absolute) || absolute }];
}

/** Close the children a session started; one that is already gone is not an error. */
export async function closeMcpServers(clients: readonly McpClient[]): Promise<void> {
  for (const client of clients) {
    try {
      await client.close();
    } catch {
      // Closing is cleanup; a server that already exited must not fail the run.
    }
  }
}
