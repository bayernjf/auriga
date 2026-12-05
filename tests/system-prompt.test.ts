import { describe, expect, it } from "vitest";
import { composeSystemPrompt } from "../src/context/system-prompt.js";
import { FullReplayAssembler, SYSTEM_PROMPT } from "../src/session.js";
import type { Session } from "../src/session.js";
import type { Tool } from "../src/types.js";

describe("composeSystemPrompt", () => {
  it("is just the base when nothing else is given", () => {
    expect(composeSystemPrompt({ base: "BASE" })).toBe("BASE");
  });

  it("puts AGENTS.md above the base and the host's prompt last", () => {
    const prompt = composeSystemPrompt({
      base: "BASE",
      agentsMd: "AGENTS",
      appended: "HOST",
    });
    expect(prompt).toBe("BASE\n\nProject instructions (AGENTS.md):\nAGENTS\n\nHOST");
  });

  it("skips blank parts", () => {
    expect(composeSystemPrompt({ base: "BASE", agentsMd: "   \n ", appended: "" })).toBe("BASE");
  });

  it("still changes when the versioned prompt changes", () => {
    // The RSI loop depends on this: appending context must not pin the prompt.
    const parts = { agentsMd: "AGENTS", appended: "HOST" };
    const first = composeSystemPrompt({ ...parts, base: "v1" });
    const second = composeSystemPrompt({ ...parts, base: "v2" });
    expect(first).toContain("v1");
    expect(second).toContain("v2");
    expect(first).not.toBe(second);
    expect(second).toContain("AGENTS");
    expect(second).toContain("HOST");
  });
});

describe("system prompt order in the assembler", () => {
  const session: Session = {
    id: "s1",
    config: { maxTurns: 1, maxOutputTokens: 100, cwd: "/tmp" },
    messages: [{ role: "user", content: "go" }],
    turns: 0,
  };
  const tools: Tool[] = [
    {
      name: "read_file",
      description: "Read a file.",
      inputSchema: { type: "object", properties: {} },
      dangerLevel: 0,
      execute: async () => ({ ok: true, output: "", truncated: false }),
    },
  ];

  it("keeps the tool list after everything the host appended", async () => {
    const prompt = composeSystemPrompt({ base: SYSTEM_PROMPT, agentsMd: "AGENTS", appended: "HOST" });
    const [system] = await new FullReplayAssembler(prompt).build(session, tools);
    const content = system?.content ?? "";
    expect(content.indexOf("AGENTS")).toBeLessThan(content.indexOf("HOST"));
    expect(content.indexOf("HOST")).toBeLessThan(content.indexOf("Available tools:"));
  });
});
