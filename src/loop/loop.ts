import { randomUUID } from "node:crypto";
import type { Message, Termination, ToolContext } from "../types.js";
import type { ContextAssembler, Session, SessionConfig } from "../session.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolExecutor } from "../tools/executor.js";
import type { ModelAdapter } from "../model/adapter.js";
import { RepeatLoopDetector } from "./loop-detector.js";
import { InMemoryEventLog, type EventLog } from "../log/event-log.js";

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
  /** Append-only event log; defaults to an in-memory log (M3). */
  log?: EventLog;
}

/**
 * M3 agent loop: a stateless driver over an append-only event log. The log is
 * the single source of truth; each turn rebuilds context via replayMessages.
 */
export async function runAgentLoop(goal: string, deps: LoopDeps): Promise<Termination> {
  const sessionId = randomUUID();
  const log = deps.log ?? new InMemoryEventLog();
  log.append({ type: "goal", message: { role: "user", content: goal } });

  const detector = new RepeatLoopDetector(deps.loopThreshold ?? 3);
  const ctx: ToolContext = { cwd: deps.config.cwd };
  const tools = deps.registry.list();
  let turns = 0;

  const terminate = (term: Termination): Termination => {
    log.append({ type: "termination", term });
    return term;
  };

  while (true) {
    const session: Session = { id: sessionId, config: deps.config, messages: log.replayMessages(), turns };
    const messages = await deps.assembler.build(session, tools);

    let msg: Message;
    try {
      msg = await deps.model.generate(messages, tools);
    } catch (e) {
      return terminate({ reason: "error", turns, lastOutput: (e as Error).message });
    }

    log.append({ type: "assistant", message: msg });
    turns += 1;

    const calls = msg.toolCalls ?? [];
    if (calls.length === 0) {
      const steering = await deps.getSteeringMessages?.();
      if (steering && steering.length > 0) {
        for (const s of steering) log.append({ type: "steering", message: s });
        continue;
      }
      return terminate({ reason: "completed", turns, lastOutput: msg.content });
    }

    if (detector.feed(msg)) {
      return terminate({ reason: "loop_detected", turns, lastOutput: msg.content, artifactPath: ctx.cwd });
    }

    // Pi-style guard: a model output truncated by the token limit may carry
    // incomplete tool-call arguments. Do not execute; fail them and re-issue.
    if (msg.finishReason === "length") {
      for (const c of calls) {
        log.append({
          type: "tool_error",
          call: c,
          effectId: randomUUID(),
          error: `Tool call "${c.name}" was not executed: the model output hit the token limit and its arguments may be truncated. Re-issue the call.`,
        });
      }
      if (turns >= deps.config.maxTurns) {
        return terminate({ reason: "max_turns", turns, lastOutput: msg.content, artifactPath: ctx.cwd });
      }
      continue;
    }

    // M1 serial execution: at most one tool call per turn (ADR-0002).
    const call = calls[0]!;
    if (!deps.registry.isAllowed(call.name)) {
      return terminate({ reason: "error", turns, lastOutput: `tool not allowed: ${call.name}` });
    }

    // Effect sandwich: record intent before execution, settle after (M3-3).
    const effectId = randomUUID();
    log.append({ type: "tool_intent", call, effectId });
    const result = await deps.executor.run(call, ctx);
    result.effectId = effectId;
    log.append({ type: "tool_settled", call, effectId, result });

    if (turns >= deps.config.maxTurns) {
      return terminate({ reason: "max_turns", turns, lastOutput: msg.content, artifactPath: ctx.cwd });
    }
  }
}
