import { describe, expect, it } from "vitest";
import {
  BudgetCalibrator,
  applyBudget,
  availableTokens,
  estimateRequest,
  estimateTokens,
} from "../src/context/budget.js";
import type { Summarizer } from "../src/context/compression.js";
import { parseArgs } from "../src/cli/args.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { MockAdapter } from "../src/model/mock.js";
import type { ModelAdapter } from "../src/model/adapter.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import type { Message, TokenUsage, Tool } from "../src/types.js";

const tool: Tool = {
  name: "noop",
  description: "no-op",
  inputSchema: { type: "object", properties: {} },
  async execute() {
    return { ok: true, output: "", truncated: false };
  },
};

function pair(id: string, content: string): Message[] {
  return [
    { role: "assistant", content: "call", toolCalls: [{ id, name: "noop", arguments: {} }] },
    { role: "tool", toolCallId: id, content },
  ];
}

/** Every tool result still has the assistant call that produced it. */
function pairingIntact(messages: readonly Message[]): boolean {
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role !== "tool") continue;
    const owner = messages.slice(0, i).some(
      (m) => m.role === "assistant" && (m.toolCalls ?? []).some((call) => call.id === message.toolCallId),
    );
    if (!owner) return false;
  }
  return true;
}

describe("token estimation", () => {
  it("estimates ASCII at 4 chars/token and CJK at 1.5 chars/token", () => {
    expect(estimateTokens("a".repeat(400))).toBe(100);
    expect(estimateTokens("中".repeat(30))).toBe(20);
    expect(estimateTokens("中".repeat(31))).toBe(21);
    expect(estimateTokens("")).toBe(0);
  });

  it("counts message overhead and tool schemas", () => {
    const one: Message[] = [{ role: "user", content: "a".repeat(400) }];
    expect(estimateRequest(one, [])).toBe(8 + 100 + 1); // + "[]" tool list
    const withTool = estimateRequest(one, [tool]);
    expect(withTool).toBeGreaterThan(8 + 100);
  });
});

describe("BudgetCalibrator", () => {
  it("moves the factor by EWMA and adjusts estimates", () => {
    const calibrator = new BudgetCalibrator();
    expect(calibrator.factor).toBe(1);
    calibrator.observe(100, 150);
    expect(calibrator.factor).toBeCloseTo(1.15, 5);
    expect(calibrator.adjust(100)).toBe(115);
  });

  it("ignores non-positive observations", () => {
    const calibrator = new BudgetCalibrator();
    calibrator.observe(0, 100);
    calibrator.observe(100, 0);
    expect(calibrator.factor).toBe(1);
  });
});

describe("availableTokens", () => {
  it("subtracts the output reserve and safety margin, never negative", () => {
    expect(availableTokens(100_000, 8000, 2048)).toBe(89_952);
    expect(availableTokens(1000, 8000, 2048)).toBe(0);
  });
});

describe("applyBudget ladder", () => {
  it("does nothing when the request already fits", async () => {
    const messages: Message[] = [{ role: "user", content: "hi" }];
    const decision = await applyBudget({ messages, tools: [], available: 10_000 });
    expect(decision.action).toBe("none");
    expect(decision.messages).toBe(messages);
    expect(decision.estimated).toBe(decision.originalEstimated);
  });

  it("trims the oldest tool results first, keeping the call pairing", async () => {
    const messages = pair("c1", "x".repeat(30_000));
    const before = estimateRequest(messages, []);
    expect(before).toBeGreaterThan(3000);
    const decision = await applyBudget({ messages, tools: [], available: 3000 });
    expect(decision.action).toBe("trim-tools");
    expect(decision.estimated).toBeLessThanOrEqual(3000);
    expect(decision.droppedChars).toBeGreaterThan(0);
    expect(decision.messages[1]?.content).toContain("[trimmed");
    expect(pairingIntact(decision.messages)).toBe(true);
  });

  it("drops the oldest complete turns when trimming is not enough", async () => {
    const messages = [1, 2, 3, 4, 5].flatMap((i) => pair(`c${i}`, "y".repeat(400)));
    const decision = await applyBudget({ messages, tools: [], available: 350 });
    expect(decision.action).toBe("drop-turns");
    expect(decision.droppedMessages).toBeGreaterThan(0);
    expect(decision.estimated).toBeLessThanOrEqual(350);
    expect(pairingIntact(decision.messages)).toBe(true);
    // The newest pair survived; the oldest is gone.
    expect(JSON.stringify(decision.messages)).toContain("c5");
    expect(JSON.stringify(decision.messages)).not.toContain('"c1"');
  });

  it("compresses the old half when dropping would go too far", async () => {
    const messages = [1, 2, 3, 4].flatMap((i) => pair(`c${i}`, "z".repeat(12_000)));
    const usage: TokenUsage = { promptTokens: 70, completionTokens: 10, totalTokens: 80 };
    let summarized = 0;
    const summarizer: Summarizer = {
      async summarize(old) {
        summarized = old.length;
        return "short summary";
      },
      get lastUsage() {
        return usage;
      },
    };
    const decision = await applyBudget({ messages, tools: [], available: 1200, summarizer });
    expect(decision.action).toBe("compress");
    expect(decision.estimated).toBeLessThanOrEqual(1200);
    expect(decision.summarizerUsage).toEqual(usage);
    expect(summarized).toBeGreaterThan(0);
    expect(JSON.stringify(decision.messages)).toContain("[budget summary");
    expect(pairingIntact(decision.messages)).toBe(true);
  });

  it("aborts when even the last rung cannot fit", async () => {
    const messages = pair("c1", "z".repeat(12_000));
    const decision = await applyBudget({ messages, tools: [], available: 50 });
    expect(decision.action).toBe("abort");
    expect(decision.estimated).toBeGreaterThan(50);
  });
});

function loopDeps(
  model: ModelAdapter,
  config: { contextWindowTokens?: number; maxOutputTokens: number },
  log = new InMemoryEventLog(),
) {
  const registry = new MapToolRegistry();
  registry.register(tool);
  return {
    log,
    deps: {
      assembler: new FullReplayAssembler(),
      model,
      registry,
      executor: new DefaultToolExecutor(registry, config.maxOutputTokens),
      config: { cwd: "/tmp", maxTurns: 10, ...config },
      log,
    },
  };
}

describe("budget in the loop", () => {
  it("logs a budget decision and the actual prompt tokens for calibration", async () => {
    const usage: TokenUsage = { promptTokens: 50, completionTokens: 4, totalTokens: 54 };
    const model: ModelAdapter = {
      lastUsage: usage,
      async generate() {
        return { role: "assistant", content: "Done." };
      },
    };
    const { deps, log } = loopDeps(model, { contextWindowTokens: 100_000, maxOutputTokens: 100 });
    const term = await runAgentLoop("hi", deps);
    expect(term.reason).toBe("completed");
    const budgets = log.events.filter((e) => e.type === "budget");
    expect(budgets).toHaveLength(2);
    expect(budgets[0]).toMatchObject({ action: "none", available: 100_000 - 100 - 2048 });
    expect(budgets[1]).toMatchObject({ actual: 50, action: "none" });
    const estimated = budgets[0]?.type === "budget" ? budgets[0].estimated : 0;
    const factor = budgets[1]?.type === "budget" ? budgets[1].factor : 0;
    expect(factor).toBeCloseTo(1 * 0.7 + (50 / estimated) * 0.3, 5);
  });

  it("fails closed before calling the model when the request cannot fit", async () => {
    let calls = 0;
    const model: ModelAdapter = {
      async generate() {
        calls += 1;
        return { role: "assistant", content: "Done." };
      },
    };
    const { deps, log } = loopDeps(model, { contextWindowTokens: 2500, maxOutputTokens: 100 });
    const term = await runAgentLoop("a".repeat(5000), deps);
    expect(term.reason).toBe("error");
    expect(term.lastOutput).toContain("context budget exceeded");
    expect(calls).toBe(0);
    expect(log.events.some((e) => e.type === "budget" && e.action === "abort")).toBe(true);
  });

  it("stays silent when no context window is configured", async () => {
    const model = new MockAdapter([{ role: "assistant", content: "Done." }]);
    const { deps, log } = loopDeps(model, { maxOutputTokens: 8000 });
    await runAgentLoop("hi", deps);
    expect(log.events.some((e) => e.type === "budget")).toBe(false);
  });
});

describe("budget CLI flags", () => {
  it("parses --context-window and --no-budget", () => {
    const args = parseArgs(["--context-window", "128000", "--no-budget", "go"]);
    expect(args.contextWindow).toBe(128_000);
    expect(args.noBudget).toBe(true);
    expect(parseArgs(["go"]).contextWindow).toBeUndefined();
  });
});