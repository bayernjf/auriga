import { describe, it, expect } from "vitest";
import { FullReplayAssembler } from "../src/session.js";
import type { Session } from "../src/session.js";
import type { Tool } from "../src/types.js";

const tool: Tool = {
  name: "read_file",
  description: "Read a file",
  inputSchema: { type: "object", properties: {} },
  async execute() {
    return { ok: true, output: "", truncated: false };
  },
};

function makeSession(): Session {
  return {
    id: "s1",
    config: { maxTurns: 50, maxOutputTokens: 8000, cwd: "/tmp" },
    messages: [{ role: "user", content: "hi" }],
    turns: 0,
  };
}

describe("FullReplayAssembler", () => {
  it("prepends system prompt with tool list and replays full history", async () => {
    const a = new FullReplayAssembler();
    const out = await a.build(makeSession(), [tool]);
    expect(out[0]?.role).toBe("system");
    expect(out[0]?.content).toContain("read_file");
    expect(out[1]?.role).toBe("user");
    expect(out).toHaveLength(2);
  });
});
