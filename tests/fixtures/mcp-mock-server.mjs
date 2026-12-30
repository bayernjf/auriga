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
let serverRequestResponses = 0;
const cancelledRequests = [];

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
    }
    return; // notification
  }

  if (msg.method === undefined && msg.id === SERVER_CANCEL_ID) {
    serverRequestResponses += 1;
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
