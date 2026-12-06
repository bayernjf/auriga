import { describe, expect, it } from "vitest";
import { ModelKitAdapter, flushHubUsage } from "../src/model/kit.js";
import { freshCachePath } from "./helpers/kit.js";
import type { Message, Tool } from "../src/types.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const primary = {
  assignment_id: "asn_test_primary",
  model: "ark-code-latest",
  alias: "content",
  role: "primary",
  modalities: ["text"],
  protocol: "openai-compatible",
  base_url: "https://ark.example.com/api/v3",
  api_key: "upstream-key",
  endpoints: { chat: "/chat/completions" },
};

const messages: Message[] = [{ role: "user", content: "hi" }];
const tools: Tool[] = [];

// Order matters in this file: the first case has to observe the state before
// any adapter in this module ever loads the kit.
describe("flushHubUsage", () => {
  it("returns at once when the kit was never loaded", async () => {
    await expect(flushHubUsage()).resolves.toBeUndefined();
  });

  it("waits for a usage report that is still in flight", async () => {
    const gates: Array<() => void> = [];
    const fetchImpl = (async (url: unknown) => {
      if (String(url).endsWith("/pub/v1/models")) {
        return jsonResponse({ project: "auriga", revision: 1, fetched_at: "x", models: [primary] });
      }
      if (String(url).endsWith("/pub/v1/usage")) {
        return new Promise<Response>((resolve) => {
          gates.push(() => resolve(jsonResponse({ accepted: true }, 202)));
        });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: "hello" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generate(messages, tools);

    // The report is scheduled, not awaited: that is the whole reason a flush
    // is needed before a short-lived process exits.
    expect(gates).toHaveLength(1);

    let done = false;
    const flushed = flushHubUsage().then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(false);

    gates[0]!();
    await flushed;
    expect(done).toBe(true);
  });
});
