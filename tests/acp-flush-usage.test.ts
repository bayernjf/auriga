// `auriga acp` returns before main()'s try/finally, so it used to exit without
// draining the fire-and-forget hub usage reports. The last prompt's usage row
// could be lost. This drives a real ACP process over stdio against a fake hub
// and checks the report reached the hub before the process exited.
import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliEntry, isolatedEnv } from "./helpers/run-cli.js";

interface Hub {
  url: string;
  usagePosts: number;
  stop(): Promise<void>;
}

async function startHub(): Promise<Hub> {
  let usagePosts = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/pub/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                model: "code-a",
                alias: "fast",
                role: "primary",
                protocol: "openai-compatible",
                base_url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
                api_key: "upstream-key",
                endpoints: { chat: "/chat/completions" },
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/pub/v1/usage") {
        usagePosts += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const body = Buffer.concat(chunks).toString("utf8");
      if (body.includes('"stream":true') || body.includes('"stream": true')) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 12, completion_tokens: 3 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    get usagePosts() {
      return usagePosts;
    },
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-acp-flush-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ACP exit drains usage", () => {
  it(
    "sends the usage report before the process exits",
    { timeout: 90000 },
    async () => {
      const hub = await startHub();
      try {
        const child = spawn(process.execPath, [cliEntry, "acp"], {
          cwd: makeDir(),
          env: isolatedEnv(makeDir(), { MODEL_HUB_URL: hub.url, MODEL_HUB_TOKEN: "tok" }),
          stdio: ["pipe", "pipe", "pipe"],
        });
        const workspace = makeDir();
        let buffer = "";
        let stderrText = "";
        child.stderr.on("data", (chunk: Buffer) => { stderrText += chunk.toString(); });
        const waiters = new Map<number, (message: Record<string, unknown>) => void>();
        child.stdout.on("data", (chunk: Buffer) => {
          buffer += chunk.toString();
          for (;;) {
            const newline = buffer.indexOf("\n");
            if (newline === -1) break;
            const line = buffer.slice(0, newline).trim();
            buffer = buffer.slice(newline + 1);
            if (!line) continue;
            const message = JSON.parse(line) as { id?: unknown };
            if (typeof message.id === "number" && waiters.has(message.id)) {
              waiters.get(message.id)!(message as Record<string, unknown>);
              waiters.delete(message.id);
            }
          }
        });
        let nextId = 1;
        const request = (method: string, params: unknown): Promise<Record<string, unknown>> =>
          new Promise((resolve, reject) => {
            const id = nextId++;
            const timer = setTimeout(() => reject(new Error(`timed out waiting for ${method}`)), 30000);
            waiters.set(id, (message) => {
              clearTimeout(timer);
              resolve(message);
            });
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
          });

        const init = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
        expect((init.result as { protocolVersion?: number } | undefined)?.protocolVersion).toBe(1);
        const created = await request("session/new", { cwd: workspace, mcpServers: [] });
        const sessionId = (created.result as { sessionId: string }).sessionId;
        const prompt = await request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: "hi" }],
        });
        expect((prompt.result as { stopReason?: string } | undefined)?.stopReason).toBe("end_turn");

        child.stdin.end();
        await new Promise<void>((resolve) => child.on("close", () => resolve()));
        expect(hub.usagePosts, `stderr: ${stderrText}`).toBeGreaterThanOrEqual(1);
      } finally {
        await hub.stop();
      }
    },
  );
});