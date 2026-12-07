// A usage report the hub refuses (4xx) is a bug on our side: a wrong feature
// label, a revoked token. The kit swallows report failures so billing never
// breaks a run, which means the only place such a refusal can surface is the
// `onUsageReportError` observer. Without it, a whole session's accounting
// disappears silently — loom ran that way for two rounds.
//
// Checked end to end against the built CLI because the observer is wired in
// `adapterFor` and the report is drained in `main`'s finally.
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedEnv, runCli } from "./helpers/run-cli.js";

interface Upstream {
  url: string;
  usagePosts: number;
  stop(): Promise<void>;
}

/** Catalog + one chat reply + a usage endpoint with a configurable status. */
async function startUpstream(usageStatus: number): Promise<Upstream> {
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
        res.writeHead(usageStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "feature_not_allowed" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      // A usage block is mandatory: auriga reports nothing when the provider
      // returns no token counts (recording zeros would fake a free call).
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
  const dir = mkdtempSync(join(tmpdir(), "auriga-usage-report-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("usage report failures are never silent", () => {
  it(
    "says REJECTED on a 4xx and still exits 0 (billing never breaks the run)",
    { timeout: 60000 },
    async () => {
      const upstream = await startUpstream(400);
      try {
        const result = await runCli(
          ["-p", "--model", "fast", "goal"],
          isolatedEnv(makeDir(), { MODEL_HUB_URL: upstream.url, MODEL_HUB_TOKEN: "tok" }),
          makeDir(),
        );
        expect(result.code).toBe(0);
        expect(upstream.usagePosts).toBeGreaterThan(0);
        expect(result.stderr).toContain("usage report REJECTED");
        expect(result.stderr).toContain("HTTP 400");
      } finally {
        await upstream.stop();
      }
    },
  );

  it(
    "keeps a 5xx as a transport failure, not a rejection",
    { timeout: 60000 },
    async () => {
      const upstream = await startUpstream(503);
      try {
        const result = await runCli(
          ["-p", "--model", "fast", "goal"],
          isolatedEnv(makeDir(), { MODEL_HUB_URL: upstream.url, MODEL_HUB_TOKEN: "tok" }),
          makeDir(),
        );
        expect(result.code).toBe(0);
        expect(result.stderr).toContain("usage report failed");
        expect(result.stderr).not.toContain("REJECTED");
      } finally {
        await upstream.stop();
      }
    },
  );
});
