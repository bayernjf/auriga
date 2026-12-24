import { describe, it, expect } from "vitest";
import { FullReplayAssembler, type Session } from "../src/session.js";
import { CompressingAssembler, type Summarizer } from "../src/context/compression.js";
import type { Message, Tool } from "../src/types.js";

const tool: Tool = {
  name: "noop",
  description: "no-op",
  inputSchema: { type: "object", properties: {} },
  async execute() {
    return { ok: true, output: "", truncated: false };
  },
};

function sessionWith(n: number): Session {
  const messages: Message[] = [];
  for (let i = 0; i < n; i++) messages.push({ role: "user", content: `msg ${i}` });
  return { id: "s", config: { maxTurns: 50, maxOutputTokens: 8000, cwd: "/tmp" }, messages, turns: n };
}

const summarizer: Summarizer = {
  async summarize(messages) {
    return `summary of ${messages.length} messages`;
  },
};

describe("CompressingAssembler", () => {
  it("does not compress at or under the threshold", async () => {
    const a = new CompressingAssembler(new FullReplayAssembler(), { maxMessages: 10, keepMessages: 4, summarizer });
    const out = await a.build(sessionWith(5), [tool]);
    expect(out).toHaveLength(6); // system prompt + 5 messages
    expect(out[0]?.content).toContain("noop");
  });

  it("compresses early messages and keeps recent ones", async () => {
    const a = new CompressingAssembler(new FullReplayAssembler(), { maxMessages: 6, keepMessages: 2, summarizer });
    const out = await a.build(sessionWith(8), [tool]);
    expect(out).toHaveLength(4); // system prompt + summary + 2 recent
    expect(out[1]?.role).toBe("system");
    expect(out[1]?.content).toContain("compressed summary of 6 earlier");
    expect(out[1]?.content).toContain("summary of 6 messages");
    expect(out[2]?.content).toBe("msg 6");
    expect(out[3]?.content).toBe("msg 7");
  });

  it("hands only the early slice to the summarizer", async () => {
    let captured = 0;
    const spy: Summarizer = { async summarize(m) { captured = m.length; return "s"; } };
    const a = new CompressingAssembler(new FullReplayAssembler(), { maxMessages: 4, keepMessages: 2, summarizer: spy });
    await a.build(sessionWith(6), [tool]);
    expect(captured).toBe(4);
  });

  it("falls back to full replay when keep covers everything", async () => {
    let called = false;
    const spy: Summarizer = { async summarize() { called = true; return "s"; } };
    const a = new CompressingAssembler(new FullReplayAssembler(), { maxMessages: 3, keepMessages: 10, summarizer: spy });
    const out = await a.build(sessionWith(5), [tool]);
    expect(called).toBe(false);
    expect(out).toHaveLength(6);
  });

  it("exposes the summary call usage once and clears it", async () => {
    const usage = { promptTokens: 120, completionTokens: 20, totalTokens: 140 };
    const u: Summarizer = {
      async summarize() {
        return "s";
      },
      get lastUsage() {
        return usage;
      },
    };
    const a = new CompressingAssembler(new FullReplayAssembler(), { maxMessages: 4, keepMessages: 2, summarizer: u });
    await a.build(sessionWith(6), [tool]);
    expect(a.takeUsage()).toEqual(usage);
    expect(a.takeUsage()).toBeUndefined();
  });

  it("has no usage to take when the threshold was not crossed", async () => {
    const usage = { promptTokens: 120, completionTokens: 20, totalTokens: 140 };
    const u: Summarizer = {
      async summarize() {
        return "s";
      },
      get lastUsage() {
        return usage;
      },
    };
    const a = new CompressingAssembler(new FullReplayAssembler(), { maxMessages: 10, keepMessages: 4, summarizer: u });
    await a.build(sessionWith(3), [tool]);
    expect(a.takeUsage()).toBeUndefined();
  });
});
