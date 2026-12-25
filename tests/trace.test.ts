import { describe, expect, it } from "vitest";
import { buildTrace, formatTrace, type TraceRecord } from "../src/trace/trace.js";
import type { LogEvent } from "../src/log/events.js";

const call = { id: "c1", name: "run_shell", arguments: { command: "npm test" } };

function failingRecords(): TraceRecord[] {
  const events: [number, LogEvent][] = [
    [1000, { type: "goal", message: { role: "user", content: "fix the failing test" } }],
    [1100, { type: "model_call", elapsedMs: 120, requestBytes: 500, ok: true }],
    [
      1200,
      {
        type: "assistant",
        message: { role: "assistant", content: "Let me run tests.", toolCalls: [call] },
      },
    ],
    [1210, { type: "tool_intent", call, effectId: "e1" }],
    [2210, { type: "tool_settled", call, effectId: "e1", result: { ok: false, output: "", truncated: false, error: "exit 1" } }],
    [2300, { type: "model_call", elapsedMs: 100, requestBytes: 600, ok: false, error: "HTTP 500" }],
    [2400, { type: "verify", command: "npm test", stdout: "", stderr: "1 failing", exitCode: 1 }],
    [
      2500,
      {
        type: "termination",
        term: { reason: "error", turns: 3, lastOutput: "boom", usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } },
      },
    ],
  ];
  return events.map(([at, event], i) => ({ line: i + 1, event: { ...event, at } as LogEvent }));
}

describe("buildTrace", () => {
  it("calls out the first deviation: a failed tool, before the later model error", () => {
    const report = buildTrace("session.jsonl", failingRecords());
    expect(report.firstProblem).toMatchObject({ line: 5, kind: "tool_settled", offsetMs: 1210 });
    expect(report.firstProblem!.detail).toBe("tool failed: run_shell: exit 1");
    expect(report.entries[4]!.problem).toBeDefined();
    // Later problems are still described on their own entries; only the first is the headline.
    expect(report.entries[5]!.problem).toContain("model call failed");
  });

  it("pairs tool_intent and tool_settled to show how long the tool ran", () => {
    const report = buildTrace("session.jsonl", failingRecords());
    expect(report.entries[4]!.summary).toContain("+1000ms");
    expect(report.entries[3]!.summary).toContain("tool_intent run_shell");
  });

  it("totals calls, errors, tokens and elapsed time", () => {
    const report = buildTrace("session.jsonl", failingRecords());
    expect(report.goal).toBe("fix the failing test");
    expect(report.totals).toMatchObject({
      events: 8,
      turns: 3,
      modelCalls: 2,
      modelErrors: 1,
      toolCalls: 1,
      toolErrors: 1,
      verifyFailures: 1,
      elapsedMs: 1500,
    });
    // No usage event: the termination's own usage is the only report there is.
    expect(report.totals.tokens?.totalTokens).toBe(15);
    expect(report.termination).toMatchObject({ reason: "error", turns: 3 });
  });

  it("reports no problem for a run that terminated completed", () => {
    const records: TraceRecord[] = [
      { line: 1, event: { type: "goal", message: { role: "user", content: "say hi" }, at: 10 } },
      { line: 2, event: { type: "assistant", message: { role: "assistant", content: "hi" }, at: 20 } },
      { line: 3, event: { type: "termination", term: { reason: "completed", turns: 1, lastOutput: "hi" }, at: 30 } },
    ];
    const report = buildTrace("ok.jsonl", records);
    expect(report.firstProblem).toBeUndefined();
    expect(formatTrace(report)).toContain("first problem: none found");
  });

  it("flags a budget abort, a truncated answer and a non-completed termination", () => {
    const abortRun = buildTrace("a.jsonl", [
      {
        line: 1,
        event: { type: "budget", estimated: 900, available: 800, action: "abort", droppedMessages: 0, droppedChars: 0, at: 1 },
      },
    ]);
    expect(abortRun.firstProblem).toMatchObject({ line: 1, kind: "budget" });

    const cut = buildTrace("b.jsonl", [
      { line: 1, event: { type: "assistant", message: { role: "assistant", content: "long", finishReason: "length" }, at: 1 } },
    ]);
    expect(cut.firstProblem).toMatchObject({ line: 1, kind: "assistant" });
    expect(cut.firstProblem!.detail).toContain("finishReason=length");

    const ended = buildTrace("c.jsonl", [
      { line: 1, event: { type: "termination", term: { reason: "max_turns", turns: 50, lastOutput: "..." }, at: 1 } },
    ]);
    expect(ended.firstProblem).toMatchObject({ line: 1, kind: "termination" });
  });

  it("keeps the corrupt tail line out of the timeline and in the report", () => {
    const report = buildTrace(
      "cut.jsonl",
      [{ line: 1, event: { type: "goal", message: { role: "user", content: "x" }, at: 1 } }],
      [{ line: 2, error: "Unexpected end of JSON input" }],
    );
    expect(report.corruptLines).toEqual([{ line: 2, error: "Unexpected end of JSON input" }]);
    expect(formatTrace(report)).toContain("corrupt line 2");
  });

  it("formats the first problem with line and offset", () => {
    const text = formatTrace(buildTrace("session.jsonl", failingRecords()));
    expect(text).toContain("first problem: line 5 (+1.21s) [tool_settled] tool failed: run_shell: exit 1");
    expect(text).toMatch(/^\s+5\s+\+1\.21s\s+tool_settled\s+.*← first problem$/m);
  });
});