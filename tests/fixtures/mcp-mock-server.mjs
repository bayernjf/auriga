import readline from "node:readline";

// Minimal stdio MCP server used by tests/mcp.test.ts. Speaks newline-delimited
// JSON-RPC on stdin/stdout and implements the tools subset only.

const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const SERVER_PING_ID = 777;

const tools = [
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

rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) return; // notification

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
        if (params.name === "echo") {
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
