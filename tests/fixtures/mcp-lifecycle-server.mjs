import readline from "node:readline";
import { writeFileSync } from "node:fs";

// Minimal stdio MCP server that records how it was started and when it was
// shut down, so a test can prove env passthrough and child cleanup.

const rl = readline.createInterface({ input: process.stdin });

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const tools = [
  {
    name: "report",
    description: "reports the environment it was started with",
    inputSchema: { type: "object", properties: {} },
  },
];

// What the child really received, written where no scrubbing happens, so a
// test can tell passthrough apart from redaction.
if (process.env.ENV_REPORT) {
  writeFileSync(
    process.env.ENV_REPORT,
    JSON.stringify({
      token: process.env.MCP_TOKEN ?? null,
      inherited: process.env.AURIGA_TEST_INHERITED ?? null,
    }),
  );
}

// The transport ends stdin first and kills the child after a grace period, so
// the marker is written as soon as stdin closes.
function markExit() {
  const marker = process.env.EXIT_MARKER;
  if (marker) writeFileSync(marker, "exited");
}
process.stdin.on("end", markExit);
process.stdin.on("close", markExit);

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

  switch (msg.method) {
    case "initialize":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          serverInfo: { name: "lifecycle", version: "1.0.0" },
        },
      });
      break;
    case "tools/list":
      send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
      break;
    case "tools/call":
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                token: process.env.MCP_TOKEN ?? null,
                inherited: process.env.AURIGA_TEST_INHERITED ?? null,
              }),
            },
          ],
        },
      });
      break;
    default:
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `method not found: ${msg.method}` },
      });
  }
});
