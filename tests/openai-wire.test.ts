import { describe, expect, it } from "vitest";
import { OpenAIAdapter } from "../src/model/openai.js";
import type { Message, Tool } from "../src/types.js";

const config = { baseUrl: "https://x", apiKey: "k", model: "m" };
const tools: Tool[] = [];

/** Capture the outgoing request body instead of talking to a real endpoint. */
function capture(): { fetch: typeof fetch; body: () => Record<string, unknown> } {
  let captured: Record<string, unknown> = {};
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }));
  }) as typeof fetch;
  return { fetch: fetchImpl, body: () => captured };
}

describe("OpenAIAdapter wire format", () => {
  it("serializes assistant tool calls as snake_case with JSON-string arguments", async () => {
    const cap = capture();
    const adapter = new OpenAIAdapter(config, cap.fetch);
    await adapter.generate(
      [
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_1", name: "read_file", arguments: { path: "a.txt" } }],
        },
        { role: "tool", toolCallId: "call_1", content: "hello" },
      ],
      tools,
    );

    const messages = cap.body().messages as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({
      role: "assistant",
      content: "",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"a.txt"}' },
        },
      ],
    });
    expect(messages[1]).toEqual({ role: "tool", content: "hello", tool_call_id: "call_1" });
    // The internal camelCase keys must never reach the wire.
    expect(JSON.stringify(cap.body())).not.toContain("toolCalls");
    expect(JSON.stringify(cap.body())).not.toContain("toolCallId");
  });

  it("keeps plain messages unchanged and drops internal-only fields", async () => {
    const cap = capture();
    const adapter = new OpenAIAdapter(config, cap.fetch);
    const messages: Message[] = [{ role: "user", content: "hi", finishReason: "stop" }];
    await adapter.generate(messages, tools);

    expect((cap.body().messages as Array<Record<string, unknown>>)[0]).toEqual({
      role: "user",
      content: "hi",
    });
  });
});
