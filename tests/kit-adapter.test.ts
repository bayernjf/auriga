import { describe, it, expect } from "vitest";
import { ModelKitAdapter, kitLoadError } from "../src/model/kit.js";
import { freshCachePath } from "./helpers/kit.js";
import type { Message, Tool } from "../src/types.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function catalog(...models: unknown[]): Response {
  return jsonResponse({ project: "auriga", revision: 1, fetched_at: "x", models });
}

/**
 * One project assignment as `GET /pub/v1/models` projects it. `modalities` and
 * `assignment_id` are part of that contract: the kit filters by modality, and
 * the usage report attributes spend by assignment.
 */
const primary = {
  assignment_id: "asn_test_primary",
  // The hub projects a vendor slug since PROJECTION_SCHEMA_VERSION 2; the
  // report carries it so rows do not fall back to echoing the model name.
  provider: "ark-plan",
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

describe("ModelKitAdapter", () => {
  it("resolves role=primary and delegates to the upstream chat endpoint", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      if (String(url).endsWith("/pub/v1/models")) {
        return catalog({ ...primary, role: "secondary", model: "other", assignment_id: "asn_secondary" }, primary);
      }
      if (String(url).endsWith("/pub/v1/usage")) return jsonResponse({ ok: true });
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "hello" } }] });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    const msg = await adapter.generate(messages, tools);

    expect(msg.content).toBe("hello");
    expect(calls[0]?.url).toBe("http://hub/pub/v1/models");
    const chat = calls.find((c) => c.url.startsWith("https://ark.example.com"));
    expect(chat?.url).toBe("https://ark.example.com/api/v3/chat/completions");
    const auth = (chat?.init.headers as Record<string, string> | undefined)?.Authorization;
    expect(auth).toBe("Bearer upstream-key");
    expect(adapter.assignmentId).toBe("asn_test_primary");
  });

  it("selects a model by alias", async () => {
    const fetchImpl = (async (url: unknown) => {
      if (String(url).endsWith("/pub/v1/models")) return catalog(primary);
      if (String(url).endsWith("/pub/v1/usage")) return jsonResponse({ ok: true });
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", model: "content", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    const msg = await adapter.generate(messages, tools);
    expect(msg.content).toBe("ok");
  });

  it("throws when the catalog has no models", async () => {
    const fetchImpl = (async (url: unknown) => {
      if (String(url).endsWith("/pub/v1/models")) return catalog();
      return jsonResponse({ ok: true });
    }) as typeof fetch;
    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await expect(adapter.generate(messages, tools)).rejects.toThrow("no models");
  });

  it("throws on unsupported protocol", async () => {
    const fetchImpl = (async (url: unknown) => {
      if (String(url).endsWith("/pub/v1/models")) return catalog({ ...primary, protocol: "anthropic" });
      return jsonResponse({ ok: true });
    }) as typeof fetch;
    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await expect(adapter.generate(messages, tools)).rejects.toThrow("unsupported");
  });

  it("streams through the hub path and calls onDelta", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      urls.push(String(url));
      if (String(url).endsWith("/pub/v1/models")) return catalog(primary);
      if (String(url).endsWith("/pub/v1/usage")) return jsonResponse({ ok: true });
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          for (const chunk of [
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: { content: "lo" }, finish_reason: null }] })}\n\n`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
            "data: [DONE]\n\n",
          ]) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    const deltas: string[] = [];
    const msg = await adapter.generateStream!(messages, tools, (t) => deltas.push(t));

    expect(deltas).toEqual(["Hel", "lo"]);
    expect(msg.content).toBe("Hello");
    expect(msg.finishReason).toBe("stop");
    // The catalog is pulled once; the stream goes to the upstream endpoint.
    expect(urls.filter((u) => u.endsWith("/pub/v1/models"))).toHaveLength(1);
    expect(urls.some((u) => u === "https://ark.example.com/api/v3/chat/completions")).toBe(true);
  });

  it("reuses one inner adapter across generate and generateStream", async () => {
    let chatCalls = 0;
    const fetchImpl = (async (url: unknown) => {
      if (String(url).endsWith("/pub/v1/models")) return catalog(primary);
      if (String(url).endsWith("/pub/v1/usage")) return jsonResponse({ ok: true });
      chatCalls += 1;
      if (chatCalls === 1) {
        return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "one" } }] });
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "two" }, finish_reason: "stop" }] })}\n\n`));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generate(messages, tools);
    const msg = await adapter.generateStream!(messages, tools, () => {});
    expect(msg.content).toBe("two");
    expect(chatCalls).toBe(2);
  });

  it("reports usage with the assignment id and token counts", async () => {
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: "hi" } }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generate(messages, tools);

    expect(report).not.toBeNull();
    const body = report as unknown as Record<string, unknown>;
    expect(body.project).toBe("auriga");
    expect(body.feature).toBe("chat");
    expect(body.billing_source).toBe("builtin");
    expect(body.assignment_id).toBe("asn_test_primary");
    expect(body.provider).toBe("ark-plan");
    expect(body.model).toBe("ark-code-latest");
    expect(body.input_tokens).toBe(10);
    expect(body.output_tokens).toBe(4);
    expect(body.http_status).toBe(200);
  });

  it("reports a failed call with the real HTTP status (G1)", async () => {
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      return new Response("upstream exploded", { status: 503 });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await expect(adapter.generate(messages, tools)).rejects.toThrow("503");

    const body = report as unknown as Record<string, unknown>;
    expect(body).not.toBeNull();
    expect(body.http_status).toBe(503);
    expect(body.input_tokens).toBe(0);
    expect(body.output_tokens).toBe(0);
    expect(body.cached).toBe(false);
    expect(body.degraded).toBe(false);
  });

  it("reports a transport failure with status 0", async () => {
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      // 模拟 DNS/连接层失败：没有 HTTP 响应，也就没有 status。
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await expect(adapter.generate(messages, tools)).rejects.toThrow("fetch failed");
    await new Promise((r) => setTimeout(r, 20));
    expect((report as unknown as Record<string, unknown>).http_status).toBe(0);
  });

  it("forwards cache and reasoning tokens to the usage report (G2/G3)", async () => {
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: "hi" } }],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 40,
          total_tokens: 140,
          prompt_tokens_details: { cached_tokens: 64 },
          completion_tokens_details: { reasoning_tokens: 12 },
        },
      });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generate(messages, tools);

    const body = report as unknown as Record<string, unknown>;
    expect(body.cache_read_tokens).toBe(64);
    expect(body.reasoning_tokens).toBe(12);
    expect(body.cached).toBe(true);
  });

  it("uses the feature label supplied by the call site", async () => {
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: "hi" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl, feature: "dream" },
      fetchImpl,
    );
    await adapter.generate(messages, tools);
    expect((report as unknown as Record<string, unknown>).feature).toBe("dream");
  });

  it("reports the projected vendor on the streaming path too", async () => {
    // Two exit paths, one report shape: a stream is a separate code path in
    // the adapter, and it used to be the one nobody asserted a body on.
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      const chunk = {
        choices: [{ delta: { content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
      };
      const body = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generateStream!(messages, tools, () => {});

    expect(report).not.toBeNull();
    const body = report as unknown as Record<string, unknown>;
    expect(body.provider).toBe("ark-plan");
    expect(body.model).toBe("ark-code-latest");
    expect(body.input_tokens).toBe(7);
    expect(body.output_tokens).toBe(2);
  });

  it("skips the usage report when the provider reported no usage", async () => {
    let usageCalls = 0;
    const fetchImpl = (async (url: unknown) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        usageCalls += 1;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { content: "hi" } }] });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generate(messages, tools);
    expect(usageCalls).toBe(0);
  });
});

describe("kitLoadError", () => {
  it("turns a missing package into one sentence without resolver internals", () => {
    const err = Object.assign(
      new Error(
        "Cannot find package '@bayjf/model-kit' imported from /Applications/x/node_modules/@bayjf/auriga/dist/model/kit.js",
      ),
      { code: "ERR_MODULE_NOT_FOUND" },
    );
    const message = kitLoadError(err).message;
    expect(message).toContain("optional @bayjf/model-kit");
    expect(message).toContain("OpenAI-compatible endpoint");
    expect(message).not.toContain("/Applications");
    expect(message).not.toContain("Cannot find package");
  });

  it("keeps the real reason for any other load failure", () => {
    const message = kitLoadError(new Error("SyntaxError: unexpected token")).message;
    expect(message).toContain("failed to load");
    expect(message).toContain("unexpected token");
  });

  it("stamps the org dimensions onto the usage row", async () => {
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: "hi" } }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      {
        hubUrl: "http://hub",
        hubToken: "tok",
        cachePath: freshCachePath(),
        fetchImpl,
        usageDimensions: { position_id: "pos_1", department_id: "dep_1", task_id: "task_1" },
      },
      fetchImpl,
    );
    await adapter.generate(messages, tools);

    const body = report as unknown as Record<string, unknown>;
    expect(body.position_id).toBe("pos_1");
    expect(body.department_id).toBe("dep_1");
    expect(body.task_id).toBe("task_1");
  });

  it("omits the org keys entirely when no dimensions are configured", async () => {
    // Absent must not become three empty strings: the hub validates each id
    // with min(1), so an empty value would 400 the whole row.
    let report: Record<string, unknown> | null = null;
    const fetchImpl = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/pub/v1/models")) return catalog(primary);
      if (target.endsWith("/pub/v1/usage")) {
        report = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { content: "hi" } }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      });
    }) as typeof fetch;

    const adapter = new ModelKitAdapter(
      { hubUrl: "http://hub", hubToken: "tok", cachePath: freshCachePath(), fetchImpl },
      fetchImpl,
    );
    await adapter.generate(messages, tools);
    const body = report as unknown as Record<string, unknown>;
    expect("position_id" in body).toBe(false);
    expect("department_id" in body).toBe(false);
    expect("task_id" in body).toBe(false);
  });
});
