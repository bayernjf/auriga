import { randomUUID } from "node:crypto";
import type { Message, Termination, ToolContext } from "../types.js";
import type { ContextAssembler, Session, SessionConfig } from "../session.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolExecutor } from "../tools/executor.js";
import type { ModelAdapter } from "../model/adapter.js";
import { RepeatLoopDetector } from "./loop-detector.js";

export interface LoopDeps {
  assembler: ContextAssembler;
  model: ModelAdapter;
  registry: ToolRegistry;
  executor: ToolExecutor;
  config: SessionConfig;
  /** Consecutive identical assistant signatures before forced stop (ADR-0003). */
  loopThreshold?: number;
  /** Steering messages queued while the agent runs (Pi-style); drained before completing. */
  getSteeringMessages?: () => Promise<Message[]>;
}

/** M1 agent loop: goal in, serial tool execution, terminal when the model stops or a guard trips. */
export async function runAgentLoop(goal: string, deps: LoopDeps): Promise<Termination> {
  const session: Session = {
    id: randomUUID(),
    config: deps.config,
    messages: [{ role: "user", content: goal }],
    turns: 0,
  };
  const detector = new RepeatLoopDetector(deps.loopThreshold ?? 3);
  const ctx: ToolContext = { cwd: deps.config.cwd };
  const tools = deps.registry.list();

  while (true) {
    const messages = deps.assembler.build(session, tools);
    let msg: Message;
    try {
      msg = await deps.model.generate(messages, tools);
    } catch (e) {
      return { reason: "error", turns: session.turns, lastOutput: (e as Error).message };
    }

    session.messages.push(msg);
    session.turns += 1;

    const calls = msg.toolCalls ?? [];
    if (calls.length === 0) {
      const steering = await deps.getSteeringMessages?.();
      if (steering && steering.length > 0) {
        session.messages.push(...steering);
        continue;
      }
      return { reason: "completed", turns: session.turns, lastOutput: msg.content };
    }

    if (detector.feed(msg)) {
      return { reason: "loop_detected", turns: session.turns, lastOutput: msg.content, artifactPath: ctx.cwd };
    }

    // Pi-style guard: a model output truncated by the token limit may carry
    // incomplete tool-call arguments. Do not execute; fail them and re-issue.
    if (msg.finishReason === "length") {
      for (const c of calls) {
        session.messages.push({
          role: "tool",
          toolCallId: c.id,
          content: `Tool call "${c.name}" was not executed: the model output hit the token limit and its arguments may be truncated. Re-issue the call.`,
        });
      }
      if (session.turns >= deps.config.maxTurns) {
        return { reason: "max_turns", turns: session.turns, lastOutput: msg.content, artifactPath: ctx.cwd };
      }
      continue;
    }

    // M1 serial execution: at most one tool call per turn (ADR-0002).
    const call = calls[0]!;
    if (!deps.registry.isAllowed(call.name)) {
      return { reason: "error", turns: session.turns, lastOutput: `tool not allowed: ${call.name}` };
    }

    const result = await deps.executor.run(call, ctx);
    session.messages.push({ role: "tool", toolCallId: call.id, content: result.output });

    if (session.turns >= deps.config.maxTurns) {
      return { reason: "max_turns", turns: session.turns, lastOutput: msg.content, artifactPath: ctx.cwd };
    }
  }
}
