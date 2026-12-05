import { describe, it, expect, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { client, ndJsonStream } from "@agentclientprotocol/sdk";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import { cliEntry, isolatedEnv, makeTempDir } from "./helpers/run-cli.js";

/**
 * The `model` config option end to end: the catalog comes from a stub hub, and
 * a switch has to reach the upstream chat request, not just the response.
 */

interface HubStub {
  url: string;
  /** Chat request bodies, in the order the session sent them. */
  chats: Array<Record<string, unknown>>;
  setModels(models: unknown[]): void;
  stop(): Promise<void>;
}

async function startHub(): Promise<HubStub> {
  let models: unknown[] = [];
  const chats: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/pub/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models }));
        return;
      }
      const raw = Buffer.concat(chunks).toString();
      chats.push(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n` +
          "data: [DONE]\n\n",
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    chats,
    setModels: (next: unknown[]) => {
      models = next;
    },
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const entry = (model: string, alias: string, role: string, baseUrl: string): Record<string, unknown> => ({
  model,
  alias,
  role,
  protocol: "openai-compatible",
  base_url: baseUrl,
  api_key: "upstream-key",
  endpoints: { chat: "/chat/completions" },
});

describe("ACP model option over stdio", () => {
  const children: ChildProcess[] = [];
  const stubs: HubStub[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const child of children.splice(0)) child.kill();
    for (const stub of stubs.splice(0)) await stub.stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeDir(): string {
    const dir = makeTempDir("auriga-acp-model-");
    dirs.push(dir);
    return dir;
  }

  function spawnAcp(cwd: string, env: Record<string, string>): ChildProcess {
    const child = spawn(process.execPath, [cliEntry, "acp", "--danger-level", "3"], {
      cwd,
      env: isolatedEnv(makeDir(), env),
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(child);
    return child;
  }

  function clientFor(child: ChildProcess) {
    const updates: SessionNotification[] = [];
    const connection = client()
      .onNotification("session/update", ({ params }) => {
        updates.push(params);
      })
      .connect(
        ndJsonStream(
          Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
          Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
        ),
      );
    return { connection, updates };
  }

  it("lists the hub catalog and switches the model the next prompt uses", { timeout: 60000 }, async () => {
    const hub = await startHub();
    stubs.push(hub);
    hub.setModels([entry("code-a", "fast", "primary", hub.url), entry("code-b", "smart", "secondary", hub.url)]);
    const dir = makeDir();
    const { connection } = clientFor(
      spawnAcp(dir, { MODEL_HUB_URL: hub.url, MODEL_HUB_TOKEN: "tok" }),
    );

    await connection.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const created = await connection.agent.request("session/new", { cwd: dir, mcpServers: [] });
    expect(created.configOptions).toEqual([
      {
        id: "model",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: "fast",
        options: [
          { value: "fast", name: "fast" },
          { value: "smart", name: "smart" },
        ],
      },
    ]);

    await connection.agent.request("session/prompt", {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "one" }],
    });
    expect(hub.chats.at(-1)?.model).toBe("code-a");

    const switched = await connection.agent.request("session/set_config_option", {
      sessionId: created.sessionId,
      configId: "model",
      value: "smart",
    });
    expect(switched.configOptions[0]).toMatchObject({ id: "model", currentValue: "smart" });

    await connection.agent.request("session/prompt", {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "two" }],
    });
    expect(hub.chats.at(-1)?.model).toBe("code-b");
    connection.close();
  });

  it("offers only the configured model when the hub cannot be reached", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const { connection } = clientFor(
      // Port 9 is closed, so the catalog read fails the way a bad endpoint does.
      spawnAcp(dir, {
        MODEL_HUB_URL: "http://127.0.0.1:9",
        MODEL_HUB_TOKEN: "tok",
        MODEL_NAME: "code-a",
      }),
    );

    await connection.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const created = await connection.agent.request("session/new", { cwd: dir, mcpServers: [] });
    expect(created.configOptions).toEqual([
      {
        id: "model",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: "code-a",
        options: [{ value: "code-a", name: "code-a" }],
      },
    ]);

    await expect(
      connection.agent.request("session/set_config_option", {
        sessionId: created.sessionId,
        configId: "model",
        value: "smart",
      }),
    ).rejects.toMatchObject({ code: -32602 });
    connection.close();
  });
});
