import { describe, expect, it } from "vitest";
import { classifyFailure } from "../src/analysis/failure.js";
import type { LogEvent } from "../src/log/events.js";

describe("classifyFailure", () => {
  it("treats a completed run as success", () => {
    const events: LogEvent[] = [
      { type: "termination", term: { reason: "completed", turns: 1, lastOutput: "ok" } },
    ];
    expect(classifyFailure(events)).toMatchObject({
      failed: false,
      category: "success",
      reason: "completed",
    });
  });

  it("classifies an unregistered tool as tool_missing", () => {
    const events: LogEvent[] = [
      { type: "termination", term: { reason: "error", turns: 1, lastOutput: "tool not allowed: foo" } },
    ];
    expect(classifyFailure(events)).toMatchObject({
      failed: true,
      category: "tool_missing",
      reason: "error",
    });
  });

  it("classifies a model call failure as model_capability", () => {
    const events: LogEvent[] = [
      { type: "termination", term: { reason: "error", turns: 1, lastOutput: "connection refused" } },
    ];
    expect(classifyFailure(events)).toMatchObject({
      failed: true,
      category: "model_capability",
      reason: "error",
    });
  });

  it("classifies loop detection as model_capability", () => {
    const events: LogEvent[] = [
      { type: "termination", term: { reason: "loop_detected", turns: 4, lastOutput: "same" } },
    ];
    expect(classifyFailure(events)).toMatchObject({
      failed: true,
      category: "model_capability",
      reason: "loop_detected",
    });
  });

  it("classifies max_turns with truncation as context_lost", () => {
    const events: LogEvent[] = [
      { type: "assistant", message: { role: "assistant", content: "", finishReason: "length" } },
      { type: "termination", term: { reason: "max_turns", turns: 50, lastOutput: "" } },
    ];
    expect(classifyFailure(events)).toMatchObject({
      failed: true,
      category: "context_lost",
      reason: "max_turns",
    });
  });

  it("classifies max_turns without truncation as model_capability", () => {
    const events: LogEvent[] = [
      { type: "termination", term: { reason: "max_turns", turns: 50, lastOutput: "" } },
    ];
    expect(classifyFailure(events)).toMatchObject({
      failed: true,
      category: "model_capability",
      reason: "max_turns",
    });
  });

  it("returns unknown when no termination was recorded", () => {
    expect(classifyFailure([])).toMatchObject({
      failed: true,
      category: "unknown",
      reason: "no_termination",
    });
  });
});
