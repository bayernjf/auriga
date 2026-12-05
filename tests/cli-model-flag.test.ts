import { describe, expect, it, afterEach } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

/** A stand-in for the upstream chat endpoint; records the model each request asked for. */
interface Upstream {
  url: string;
  models: string[];
  setCatalog(models: unknown[]): void;
  stop(): Promise<void>;
}

async function startUpstream(): Promise<Upstream> {
  let catalog: unknown[] = [];
  const models: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/pub/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models: catalog }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as {
        model?: string;
        stream?: boolean;
      };
      models.push(body.model ?? "");
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n` +
            "data: [DONE]\n\n",
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    models,
    setCatalog: (next: unknown[]) => {
      catalog = next;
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
  const dir = mkdtempSync(join(tmpdir(), "auriga-cli-model-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("--model", () => {
  it("exits 2 when no real model is configured", async () => {
    const dir = makeDir();
    const result = await runCli(["-p", "--model", "smart", "goal"], isolatedEnv(makeDir()), dir);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--model needs a real model configuration");
  });

  it("overrides the model of a direct source", { timeout: 60000 }, async () => {
    const upstream = await startUpstream();
    try {
      const dir = makeDir();
      const result = await runCli(
        ["-p", "--model", "other-model", "goal"],
        isolatedEnv(makeDir(), {
          MODEL_HUB_BASE_URL: upstream.url,
          MODEL_HUB_API_KEY: "key",
          MODEL_NAME: "configured-model",
        }),
        dir,
      );
      expect(result.code).toBe(0);
      expect(upstream.models).toEqual(["other-model"]);
    } finally {
      await upstream.stop();
    }
  });

  it("picks a hub model by alias", { timeout: 60000 }, async () => {
    const upstream = await startUpstream();
    try {
      upstream.setCatalog([
        {
          model: "code-a",
          alias: "fast",
          role: "primary",
          protocol: "openai-compatible",
          base_url: upstream.url,
          api_key: "upstream-key",
          endpoints: { chat: "/chat/completions" },
        },
        {
          model: "code-b",
          alias: "smart",
          role: "secondary",
          protocol: "openai-compatible",
          base_url: upstream.url,
          api_key: "upstream-key",
          endpoints: { chat: "/chat/completions" },
        },
      ]);
      const dir = makeDir();
      const result = await runCli(
        ["-p", "--model", "smart", "goal"],
        isolatedEnv(makeDir(), { MODEL_HUB_URL: upstream.url, MODEL_HUB_TOKEN: "tok" }),
        dir,
      );
      expect(result.code).toBe(0);
      expect(upstream.models).toEqual(["code-b"]);
    } finally {
      await upstream.stop();
    }
  });
});
