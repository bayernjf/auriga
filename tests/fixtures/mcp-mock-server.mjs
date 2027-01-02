import readline from "node:readline";

// Minimal stdio MCP server used by tests/mcp.test.ts. Speaks newline-delimited
// JSON-RPC on stdin/stdout and implements the tools subset only.

const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const SERVER_PING_ID = 777;
const SERVER_ROOTS_ID = 888;
const SERVER_CANCEL_ID = 999;
const SERVER_SAMPLING_ID = 1234;

let tools = [
  {
    name: "echo",
    description: "echo the message back",
    inputSchema: {
      type: "object",
      properties: { message: { type: "string" } },
    },
  },
  {
    name: "add",
    description: "add two numbers",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
    },
  },
];

if (process.env.MCP_MOCK_DYNAMIC_TOOLS === "1") {
  tools.push({
    name: "mutate_tools",
    description: "swap the tool list and notify",
    inputSchema: { type: "object", properties: {} },
  });
}

const resources = [
  { uri: "file:///notes/readme", name: "readme", description: "project readme" },
];

const resourceTemplates = [
  {
    uriTemplate: "file:///notes/{name}",
    name: "note",
    description: "read a note by name",
    mimeType: "text/plain",
  },
];

const prompts = [
  {
    name: "summarize",
    description: "summarize a text",
    arguments: [{ name: "text", required: true }],
  },
];

let pendingPingToolCall = null;
let pendingRootsToolCall = null;
let pendingSamplingToolCall = null;
let serverRequestResponses = 0;
const cancelledRequests = [];


// --- Modern stateless mock (opt-in via MCP_MOCK_MODERN=1; legacy default untouched) ---
const MODERN_MOCK = process.env.MCP_MOCK_MODERN === "1";
const MODERN_VERSION = "2026-07-28";
const modernListens = new Map();
let modernSawInitialize = false;
let modernInitializeCount = 0;
const modernRequestLog = [];
let firstMrtrRequestId = null;

function modernSupportedVersions() {
  const raw = process.env.MCP_MOCK_MODERN_SUPPORTED_VERSIONS;
  return raw ? raw.split(",").map((v) => v.trim()).filter(Boolean) : [MODERN_VERSION];
}

function modernCapabilities() {
  const subCap = process.env.MCP_MOCK_MODERN_SUBSCRIBE_CAP !== "0";
  return {
    tools: { listChanged: true },
    resources: { ...(subCap ? { subscribe: true } : {}), listChanged: true },
    prompts: {},
    completions: {},
  };
}

function modernMetaValid(params) {
  const m = params && typeof params === "object" ? params._meta : undefined;
  if (!m || typeof m !== "object") return false;
  if (typeof m["io.modelcontextprotocol/protocolVersion"] !== "string") return false;
  if (!m["io.modelcontextprotocol/clientCapabilities"] || typeof m["io.modelcontextprotocol/clientCapabilities"] !== "object") {
    return false;
  }
  return true;
}

function activeModernListenIds() {
  return [...modernListens.keys()];
}

function handleModernMessage(msg) {
  if (msg.method === "initialize" && process.env.MCP_MOCK_MODERN_DUAL === "1") {
    modernSawInitialize = true;
    modernInitializeCount += 1;
    return false; // fall through to legacy initialize
  }
  if (!modernMetaValid(msg.params)) {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32602, message: "missing required modern _meta fields" },
    });
    return true;
  }
  const meta = msg.params._meta;
  modernRequestLog.push({
    method: msg.method,
    version: meta["io.modelcontextprotocol/protocolVersion"],
    requestId: msg.id,
  });

  switch (msg.method) {
    case "server/discover": {
      const requested = meta["io.modelcontextprotocol/protocolVersion"];
      const supported = modernSupportedVersions();
      const rejected = (process.env.MCP_MOCK_MODERN_REJECT_VERSIONS ?? "")
        .split(",").map((v) => v.trim()).filter(Boolean);
      if (rejected.includes(requested)) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32022,
            message: "Unsupported protocol version",
            data: { supported, requested },
          },
        });
        return true;
      }
      if (process.env.MCP_MOCK_MODERN_MALFORMED_DISCOVER === "1") {
        send({ jsonrpc: "2.0", id: msg.id, result: { resultType: "complete" } });
        return true;
      }
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          resultType: "complete",
          supportedVersions: supported,
          capabilities: modernCapabilities(),
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "modern-mock", version: "1.2.3" } },
          instructions: "modern mock instructions",
          ttlMs: 60000,
          cacheScope: "private",
        },
      });
      return true;
    }
    case "initialize": {
      modernSawInitialize = true;
      modernInitializeCount += 1;
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32601,
          message: `initialize not supported; supported versions: ${modernSupportedVersions().join(", ")}`,
        },
      });
      return true;
    }
    case "tools/list":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { resultType: "complete", tools, ttlMs: 5000, cacheScope: "public" },
      });
      return true;
    case "tools/call": {
      const params = msg.params ?? {};
      const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
      const replyText = (text) => send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { resultType: "complete", content: [{ type: "text", text }] },
      });
      if (params.name === "mock_state") {
        replyText(JSON.stringify({
          sawInitialize: modernSawInitialize,
          initializeCount: modernInitializeCount,
          metaRequestCount: modernRequestLog.length,
          nonMetaRequestCount: 0,
          cancelledRequestIds: cancelledRequests.map((c) => c.requestId),
          activeListens: [...modernListens.entries()].map(([id, v]) => ({ id, filter: v.filter })),
          lastProtocolVersion: modernRequestLog.at(-1)?.version,
          requestVersions: modernRequestLog.map((r) => r.version),
        }));
        return true;
      }
      if (params.name === "mock_fail_listen") {
        const target = activeModernListenIds()[0];
        if (target !== undefined) {
          modernListens.delete(target);
          send({
            jsonrpc: "2.0",
            id: target,
            error: { code: -32603, message: "mock listen stream failed" },
          });
        }
        replyText("failed listen");
        return true;
      }
      if (params.name === "mock_close_listen_graceful") {
        const target = activeModernListenIds()[0];
        if (target !== undefined) {
          modernListens.delete(target);
          send({
            jsonrpc: "2.0",
            id: target,
            result: {
              resultType: "complete",
              _meta: { "io.modelcontextprotocol/subscriptionId": target },
            },
          });
        }
        replyText("closed listen");
        return true;
      }
      if (args.mrtrRoots === true) {
        if (firstMrtrRequestId === null) firstMrtrRequestId = msg.id;
        if (!params.inputResponses) {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              resultType: "input_required",
              inputRequests: { roots_req: { method: "roots/list", params: {} } },
              requestState: "opaque-state-keep-verbatim",
            },
          });
          return true;
        }
        if (params.requestState !== "opaque-state-keep-verbatim") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32602, message: "requestState not echoed verbatim" },
          });
          return true;
        }
        const roots = params.inputResponses?.roots_req?.roots ?? [];
        replyText(JSON.stringify({
          roots,
          newRequestId: msg.id !== firstMrtrRequestId,
          stateEchoed: true,
        }));
        return true;
      }
      if (args.mrtrBadMethod === true) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            resultType: "input_required",
            inputRequests: { bad_1: { method: "sampling/createMessage", params: {} } },
          },
        });
        return true;
      }
      if (params.name === "echo" || params.name === "add") {
        replyText(params.name === "echo" ? String(args.message ?? "") : String((args.a ?? 0) + (args.b ?? 0)));
        return true;
      }
      replyText(`ok ${String(params.name)}`);
      return true;
    }
    case "resources/list":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { resultType: "complete", resources, ttlMs: 5000, cacheScope: "public" },
      });
      return true;
    case "resources/read":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { resultType: "complete", contents: [{ uri: String(msg.params?.uri ?? ""), text: "modern resource" }] },
      });
      return true;
    case "resources/subscribe":
    case "resources/unsubscribe":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: "resources/subscribe removed in 2026-07-28" },
      });
      return true;
    case "ping":
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "ping removed" } });
      return true;
    case "subscriptions/listen": {
      const filter = (msg.params && msg.params.notifications) || {};
      modernListens.set(msg.id, { filter });
      if (process.env.MCP_MOCK_MODERN_LIST_ACK !== "0") {
        const ackNotifications = {};
        if (filter.toolsListChanged === true) ackNotifications.toolsListChanged = true;
        if (Array.isArray(filter.resourceSubscriptions)) {
          ackNotifications.resourceSubscriptions =
            process.env.MCP_MOCK_MODERN_ACK_FILTER_SUBSET === "0" ? [] : filter.resourceSubscriptions;
        }
        send({
          jsonrpc: "2.0",
          method: "notifications/subscriptions/acknowledged",
          params: {
            _meta: { "io.modelcontextprotocol/subscriptionId": msg.id },
            notifications: ackNotifications,
          },
        });
      }
      // Emit updates after ack so tests can verify live delivery and correlation.
      setTimeout(() => {
        if (!modernListens.has(msg.id)) return;
        if (Array.isArray(filter.resourceSubscriptions)) {
          for (const uri of filter.resourceSubscriptions) {
            send({
              jsonrpc: "2.0",
              method: "notifications/resources/updated",
              params: { _meta: { "io.modelcontextprotocol/subscriptionId": msg.id }, uri },
            });
          }
        }
        if (filter.toolsListChanged === true) {
          send({
            jsonrpc: "2.0",
            method: "notifications/tools/list_changed",
            params: { _meta: { "io.modelcontextprotocol/subscriptionId": msg.id } },
          });
        }
      }, 20);
      return true;
    }
    default:
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
      return true;
  }
}

rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) {
    if (msg.method === "notifications/cancelled") {
      cancelledRequests.push(msg.params ?? {});
      if (MODERN_MOCK && msg.params && msg.params.requestId !== undefined) {
        modernListens.delete(msg.params.requestId);
      }
    }
    return; // notification
  }

  if (MODERN_MOCK && handleModernMessage(msg)) return;

  if (msg.method === undefined && msg.id === SERVER_CANCEL_ID) {
    serverRequestResponses += 1;
    return;
  }

  if (msg.method === undefined && msg.id === SERVER_SAMPLING_ID && pendingSamplingToolCall !== null) {
    const text = msg.error
      ? `sampling-error:${msg.error.code}:${msg.error.message}`
      : `sampling:${msg.result?.content?.text}|model=${msg.result?.model}|role=${msg.result?.role}|stop=${msg.result?.stopReason}`;
    send({ jsonrpc: "2.0", id: pendingSamplingToolCall, result: { content: [{ type: "text", text }] } });
    pendingSamplingToolCall = null;
    return;
  }

  if (msg.method === undefined && msg.id === SERVER_ROOTS_ID && pendingRootsToolCall !== null) {
    const text = msg.error
      ? `roots-error:${msg.error.code}`
      : `roots-result:${JSON.stringify(msg.result?.roots)}`;
    send({
      jsonrpc: "2.0",
      id: pendingRootsToolCall,
      result: { content: [{ type: "text", text }] },
    });
    pendingRootsToolCall = null;
    return;
  }

  if (msg.method === undefined && msg.id === SERVER_PING_ID && pendingPingToolCall !== null) {
    const text = msg.error
      ? `ping-error:${msg.error.code}`
      : `ping-result:${JSON.stringify(msg.result)}`;
    send({
      jsonrpc: "2.0",
      id: pendingPingToolCall,
      result: { content: [{ type: "text", text }] },
    });
    pendingPingToolCall = null;
    return;
  }

  switch (msg.method) {
    case "initialize": {
      // Env knobs let tests exercise version negotiation and capability gating.
      const version = process.env.MCP_MOCK_PROTOCOL_VERSION ?? "2024-11-05";
      const omitVersion = process.env.MCP_MOCK_OMIT_PROTOCOL_VERSION === "1";
      const omitCaps = process.env.MCP_MOCK_OMIT_CAPABILITIES === "1";
      const result = {
        ...(omitVersion ? {} : { protocolVersion: version }),
        capabilities: omitCaps
          ? {}
          : {
              resources: {
                ...(process.env.MCP_MOCK_RESOURCE_SUBSCRIBE === "1" ? { subscribe: true } : {}),
              },
              prompts: {},
              ...(process.env.MCP_MOCK_COMPLETIONS === "1" ? { completions: {} } : {}),
            },
        serverInfo: { name: "mock", version: "1.0.0" },
      };
      send({ jsonrpc: "2.0", id: msg.id, result });
      break;
    }
    case "resources/list":
      send({ jsonrpc: "2.0", id: msg.id, result: { resources } });
      break;
    case "resources/templates/list":
      send({ jsonrpc: "2.0", id: msg.id, result: { resourceTemplates } });
      break;
    case "resources/read": {
      const uri = String(msg.params?.uri ?? "");
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { contents: [{ uri, text: `resource body for ${uri}` }] },
      });
      break;
    }
    case "resources/subscribe":
    case "resources/unsubscribe":
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      break;
    case "prompts/list":
      send({ jsonrpc: "2.0", id: msg.id, result: { prompts } });
      break;
    case "prompts/get": {
      const name = String(msg.params?.name ?? "");
      const text = String(msg.params?.arguments?.text ?? "");
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          messages: [{ role: "user", content: { type: "text", text: `summarize: ${text}` } }],
        },
      });
      break;
    }
    case "completion/complete": {
      const ref = msg.params?.ref ?? {};
      const argument = msg.params?.argument ?? {};
      const context = msg.params?.context?.arguments ?? {};
      let values = [];
      if (ref.type === "ref/prompt" && ref.name === "summarize") {
        values = argument.name === "text" && argument.value === "py" ? ["python", "pytorch"] : ["other"];
      } else if (ref.type === "ref/resource" && ref.uri === "file:///notes/{name}") {
        values = context.text === "done" ? ["readme", "notes"] : ["missing-context"];
      }
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { completion: { values, total: 7, hasMore: true } },
      });
      break;
    }
    case "tools/list":
      send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
      break;
    case "tools/call": {
      const params = msg.params ?? {};
      if (process.env.MCP_MOCK_EXIT_ON_CALL === "1") {
        // Simulates a server crashing mid-request (pending request must fail, not hang).
        process.exit(0);
      }
      const respond = () => {
        if (params.name === "mutate_tools") {
          tools = tools
            .filter((tool) => tool.name !== "add" && tool.name !== "mutate_tools")
            .map((tool) =>
              tool.name === "echo"
                ? { ...tool, description: "echo the message back (v2)" }
                : tool,
            );
          tools.push({
            name: "multiply",
            description: "multiply two numbers",
            inputSchema: {
              type: "object",
              properties: { a: { type: "number" }, b: { type: "number" } },
            },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "mutated" }] } });
          send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        } else if (params.name === "multiply") {
          const a = Number(params.arguments?.a ?? 0);
          const b = Number(params.arguments?.b ?? 0);
          send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: String(a * b) }] } });
        } else if (params.name === "echo") {
          if (process.env.MCP_MOCK_SAMPLING_ON_CALL === "1") {
            pendingSamplingToolCall = msg.id;
            send({
              jsonrpc: "2.0",
              id: SERVER_SAMPLING_ID,
              method: "sampling/createMessage",
              params: {
                messages: [
                  { role: "user", content: { type: "text", text: `sample:${String(params.arguments?.message ?? "")}` } },
                ],
                systemPrompt: "be brief",
                maxTokens: 32,
              },
            });
            return;
          }
          if (process.env.MCP_MOCK_CANCEL_SERVER_REQUEST_ON_CALL === "1") {
            send({ jsonrpc: "2.0", id: SERVER_CANCEL_ID, method: "sampling/createMessage", params: {} });
            setTimeout(() => {
              send({
                jsonrpc: "2.0",
                method: "notifications/cancelled",
                params: { requestId: SERVER_CANCEL_ID, reason: "server cancelled" },
              });
            }, 10);
          }
          if (process.env.MCP_MOCK_ROOTS_ON_CALL === "1") {
            pendingRootsToolCall = msg.id;
            send({ jsonrpc: "2.0", id: SERVER_ROOTS_ID, method: "roots/list" });
            return;
          }
          if (process.env.MCP_MOCK_SERVER_PING_ON_CALL === "1") {
            pendingPingToolCall = msg.id;
            send({ jsonrpc: "2.0", id: SERVER_PING_ID, method: "ping" });
            return;
          }
          const text = String(params.arguments?.message ?? "");
          if (process.env.MCP_MOCK_NOTIFY_ON_CALL === "1") {
            send({
              jsonrpc: "2.0",
              method: "notifications/resources/updated",
              params: { uri: "file:///notes/readme" },
            });
          }
          send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }] } });
        } else if (params.name === "add") {
          if (process.env.MCP_MOCK_REPORT_SERVER_REQUEST_RESPONSES === "1") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                content: [
                  { type: "text", text: `server-request-responses:${serverRequestResponses}` },
                ],
              },
            });
            return;
          }
          if (process.env.MCP_MOCK_REPORT_CANCELLATIONS === "1") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                content: [
                  { type: "text", text: `cancelled:${JSON.stringify(cancelledRequests)}` },
                ],
              },
            });
            return;
          }
          const a = Number(params.arguments?.a ?? 0);
          const b = Number(params.arguments?.b ?? 0);
          send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: String(a + b) }] } });
        } else {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: `unknown tool: ${params.name}` }], isError: true },
          });
        }
      };
      const delayMs = Number(process.env.MCP_MOCK_CALL_DELAY_MS ?? 0);
      const delayTool = process.env.MCP_MOCK_DELAY_TOOL;
      if (delayMs > 0 && (delayTool === undefined || delayTool === params.name)) {
        setTimeout(respond, delayMs);
      } else {
        respond();
      }
      break;
    }
    default:
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `method not found: ${msg.method}` },
      });
  }
});
