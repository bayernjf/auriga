import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

interface Upstream {
  url: string;
  models: string[];
  auths: string[];
  stop(): Promise<void>;
}

async function startUpstream(statusByModel: Record<string, number>): Promise<Upstream> {
  const models: string[] = [];
  const auths: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { model?: string };
      const model = body.model ?? "";
      models.push(model);
      auths.push(req.headers.authorization ?? "");
      const status = statusByModel[model] ?? 200;
      if (status !== 200) {
        res.writeHead(status, { "Content-Type": "text/plain" });
        res.end(`model ${model} failed with ${status}`);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: `answer from ${model}` } }],
          usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    models,
    auths,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-cli-fallback-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function envFor(upstream: Upstream, model: string): NodeJS.ProcessEnv {
  return isolatedEnv(makeDir(), {
    MODEL_HUB_BASE_URL: upstream.url,
    MODEL_HUB_API_KEY: "key",
    MODEL_NAME: model,
  });
}

describe("--fallback-models (AU-90)", () => {
  it("switches after transient primary failures and audits reason, usage and final model", { timeout: 60000 }, async () => {
    const upstream = await startUpstream({ primary: 503, backup: 200 });
    try {
      const dir = makeDir();
      const logFile = join(dir, "run.jsonl");
      const result = await runCli(
        ["-p", "--fallback-models", "backup", "--log-file", logFile, "goal"],
        envFor(upstream, "primary"),
        dir,
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("answer from backup");
      // The primary uses its bounded 3-attempt server-error budget, then the fallback answers.
      expect(upstream.models).toEqual(["primary", "primary", "primary", "backup"]);

      const events = readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const switchEvent = events.find((e) => e.type === "model_switch");
      expect(switchEvent).toMatchObject({ type: "model_switch", from: "primary", to: "backup" });
      expect(String(switchEvent?.reason)).toContain("503");
      expect(events.find((e) => e.type === "model_call" && e.ok === true)).toMatchObject({ model: "backup" });
      expect(events.find((e) => e.type === "usage")).toMatchObject({
        model: "backup",
        usage: { promptTokens: 7, completionTokens: 2, totalTokens: 9 },
      });
    } finally {
      await upstream.stop();
    }
  });

  it("fails fast on a deterministic 400 without touching the fallback", { timeout: 60000 }, async () => {
    const upstream = await startUpstream({ primary: 400, backup: 200 });
    try {
      const dir = makeDir();
      const result = await runCli(
        ["-p", "--fallback-models", "backup", "goal"],
        envFor(upstream, "primary"),
        dir,
      );
      expect(result.code).toBe(1);
      expect(upstream.models).toEqual(["primary"]);
    } finally {
      await upstream.stop();
    }
  });

  it("uses a fallback object with its own endpoint and key", { timeout: 60000 }, async () => {
    const primary = await startUpstream({ primary: 503 });
    const backup = await startUpstream({ backup: 200 });
    try {
      const dir = makeDir();
      const configPath = join(dir, "model.json");
      writeFileSync(
        configPath,
        JSON.stringify({
          baseUrl: primary.url,
          apiKey: "primary-key",
          model: "primary",
          fallbackModels: [{ model: "backup", baseUrl: backup.url, apiKey: "backup-key" }],
        }),
        { mode: 0o600 },
      );
      const result = await runCli(
        ["-p", "--model-config", configPath, "goal"],
        isolatedEnv(makeDir()),
        dir,
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("answer from backup");
      expect(primary.models).toEqual(["primary", "primary", "primary"]);
      expect(backup.models).toEqual(["backup"]);
      expect(primary.auths).toEqual(["Bearer primary-key", "Bearer primary-key", "Bearer primary-key"]);
      expect(backup.auths).toEqual(["Bearer backup-key"]);
    } finally {
      await primary.stop();
      await backup.stop();
    }
  });

  it("refuses --fallback-models when no real model is configured", async () => {
    const dir = makeDir();
    const result = await runCli(
      ["-p", "--fallback-models", "backup", "goal"],
      isolatedEnv(makeDir()),
      dir,
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--fallback-models needs a real model configuration");
  });
});
