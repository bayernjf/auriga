import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import { proposePromptImprovement } from "../src/analysis/improvement.js";
import { VersionedPrompt } from "../src/improvement/versioned-prompt.js";
import type { LogEvent } from "../src/log/events.js";
import { FullReplayAssembler, SYSTEM_PROMPT } from "../src/session.js";
import type { Session } from "../src/session.js";

function session(): Session {
  return { id: "s", config: { maxTurns: 5, maxOutputTokens: 100, cwd: "/tmp" }, messages: [], turns: 0 };
}

describe("VersionedPrompt", () => {
  it("starts at version 1 with the baseline", () => {
    const vp = new VersionedPrompt("base");
    expect(vp.current()).toBe("base");
    expect(vp.history()).toHaveLength(1);
    expect(vp.history()[0]?.version).toBe(1);
  });

  it("applies a prompt as a new version and records the proposal", () => {
    const vp = new VersionedPrompt("base");
    const v = vp.apply("improved", "p-1", new Date("2026-12-01T00:00:00Z"));
    expect(v).toBe(2);
    expect(vp.current()).toBe("improved");
    expect(vp.history()[1]).toMatchObject({ version: 2, prompt: "improved", proposalId: "p-1" });
  });

  it("rolls back to an earlier version as a fresh, auditable version", () => {
    const vp = new VersionedPrompt("base");
    vp.apply("improved", "p-1");
    const v = vp.rollback(1);
    expect(v).toBe(3);
    expect(vp.current()).toBe("base");
    expect(vp.history()).toHaveLength(3);
    expect(vp.history()[2]).toMatchObject({ version: 3, prompt: "base" });
    expect(vp.history()[2]?.proposalId).toBeUndefined();
  });

  it("throws on an unknown rollback version", () => {
    const vp = new VersionedPrompt("base");
    expect(() => vp.rollback(99)).toThrow("unknown prompt version: 99");
  });
});

describe("proposePromptImprovement", () => {
  it("derives a prompt directive from a failure category", () => {
    const events: LogEvent[] = [
      { type: "termination", term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" } },
    ];
    const p = proposePromptImprovement(classifyFailure(events), "id-1", new Date("2026-12-01T00:00:00Z"));
    expect(p).toMatchObject({
      id: "id-1",
      kind: "system_prompt",
      target: "system_prompt",
      from: { category: "tool_missing" },
    });
    expect(p.patch).toContain("available tool list");
  });
});

describe("FullReplayAssembler prompt injection", () => {
  it("uses the injected prompt", async () => {
    const assembler = new FullReplayAssembler("CUSTOM PROMPT");
    const msgs = await assembler.build(session(), []);
    expect(msgs[0]?.content).toContain("CUSTOM PROMPT");
  });

  it("defaults to the built-in prompt", async () => {
    const assembler = new FullReplayAssembler();
    const msgs = await assembler.build(session(), []);
    expect(msgs[0]?.content).toContain(SYSTEM_PROMPT);
  });
});
