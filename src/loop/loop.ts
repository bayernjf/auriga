import { randomUUID } from "node:crypto";
import type { Message, Termination, TokenUsage, ToolCall, ToolContext, ToolResult } from "../types.js";
import { addUsage } from "../model/usage.js";
import type { ContextAssembler, Session, SessionConfig } from "../session.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolExecutor } from "../tools/executor.js";
import type { ModelAdapter } from "../model/adapter.js";
import { RepeatLoopDetector } from "./loop-detector.js";
import { describeError } from "./errors.js";
import { InMemoryEventLog, type EventLog } from "../log/event-log.js";
import type { Hook, RunContext, TurnContext } from "../plugin/types.js";
import type { HostHooks } from "../host/hooks/types.js";
import { runAfterRun, runAfterTurn, runBeforeRun, runBeforeTurn } from "../plugin/hooks.js";
import {
  BudgetCalibrator,
  DEFAULT_BUDGET_SAFETY_MARGIN,
  applyBudget,
  availableTokens,
  type BudgetAction,
} from "../context/budget.js";
import { ModelSummarizer } from "../model/summarizer.js";
import { backendForContext, type ExecutionBackend } from "../execution/index.js";
import type { DiagnosticsProvider } from "../lsp/types.js";

/** Consecutive Stop-hook blocks allowed before the run is ended anyway. */
const MAX_STOP_HOOK_BLOCKS = 3;
const MAX_LENGTH_NUDGES = 3;

function appendModelAudit(log: EventLog, model: ModelAdapter): void {
  for (const event of model.drainAuditEvents?.() ?? []) {
    log.append({ ...event });
  }
}

export interface LoopDeps {
  assembler: ContextAssembler;
  model: ModelAdapter;
  registry: ToolRegistry;
  executor: ToolExecutor;
  config: SessionConfig;
  /** Stop the current turn and return reason "aborted" (interactive Ctrl+C). */
  signal?: AbortSignal;
  /** Consecutive identical assistant signatures before forced stop (ADR-0003). */
  loopThreshold?: number;
  /** Steering messages queued while the agent runs (Pi-style); drained before completing. */
  getSteeringMessages?: () => Promise<Message[]>;
  /** Append-only event log; defaults to an in-memory log (M3). */
  log?: EventLog;
  /** Plugin lifecycle hooks (ADR-0005); optional, called around the run and each turn. */
  hooks?: Hook[];
  /** Host lifecycle hooks from `~/.auriga/settings.json`. */
  hostHooks?: HostHooks;
  /** Run log id; defaults to a fresh UUID (the settings hooks report it). */
  sessionId?: string;
  /** Run log path, if the caller writes one. */
  transcriptPath?: string;
  /** A resumed run reports `resume` to SessionStart. */
  resumed?: boolean;
  /** The host already ran SessionStart when the session opened (ACP). */
  skipSessionStart?: boolean;
  /** Streamed text delta from the model (CLI live output; optional). */
  onDelta?: (text: string) => void;
  /** Tool-call echo: emitted just before a tool runs (CLI presentation; optional). */
  onToolStart?: (call: ToolCall) => void;
  /** Tool-call echo: emitted after a tool settles (CLI presentation; optional). */
  onToolSettle?: (call: ToolCall, result: ToolResult) => void;
  /** Verify command run after each successful write_file or edit_file (Aider reflected_message). */
  verifyCommand?: string;
  /** Post-edit LSP diagnostics provider (AU-86); failures never block the loop. */
  diagnostics?: DiagnosticsProvider;
  /** Dynamic plan-mode state; checked before each turn/tool context is built. */
  getPlanMode?: () => boolean;
  /** Session id used by plan tooling. */
  planSessionId?: string;
  /** Execution backend (AU-91); defaults to a local backend for config.cwd. */
  backend?: ExecutionBackend;
}

/** Start a new session: record the goal, then drive the loop. */
export async function runAgentLoop(goal: string, deps: LoopDeps): Promise<Termination> {
  const log = deps.log ?? new InMemoryEventLog();
  log.append({ type: "goal", message: { role: "user", content: goal } });
  return driveLoop(log, deps, goal);
}

/** Resume an interrupted session: reconcile unsettled effects, then drive on. */
export async function resumeAgentLoop(deps: LoopDeps, goal?: string): Promise<Termination> {
  const log = deps.log ?? new InMemoryEventLog();
  const backend =
    deps.backend ??
    backendForContext({
      cwd: deps.config.cwd,
      ...(deps.config.sandbox !== undefined ? { sandbox: deps.config.sandbox } : {}),
    });
  const ctx: ToolContext = {
    cwd: deps.config.cwd,
    backend,
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  await reconcilePending(log, deps, ctx);
  // A resumed session may also carry a new goal (H3-2): the unfinished tool
  // calls settle first, then the new request joins the same conversation.
  if (goal !== undefined) log.append({ type: "goal", message: { role: "user", content: goal } });
  return driveLoop(log, { ...deps, resumed: true }, goal);
}

/** Re-run unsettled tool intents so every effect is settled before continuing (M4-3). */
async function reconcilePending(log: EventLog, deps: LoopDeps, ctx: ToolContext): Promise<void> {  for (const pending of log.pendingEffects()) {
    if (!deps.registry.isAllowed(pending.call.name)) {
      log.append({ type: "tool_error", call: pending.call, effectId: pending.effectId, error: `tool not allowed: ${pending.call.name}` });
      continue;
    }
    try {
      const result = await deps.executor.run(pending.call, ctx);
      result.effectId = pending.effectId;
      log.append({ type: "tool_settled", call: pending.call, effectId: pending.effectId, result });
    } catch (e) {
      log.append({ type: "tool_error", call: pending.call, effectId: pending.effectId, error: (e as Error).message });
    }
  }
}

/** Run the verify command through the session backend (never throws). */
async function runVerifyCommand(
  command: string,
  cwd: string,
  backend: ExecutionBackend,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  const result = await backend.exec({
    command,
    cwd,
    timeoutMs: 30_000,
    label: "command",
    ...(signal !== undefined ? { signal } : {}),
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.timedOut || result.aborted || result.cancelled ? null : result.exitCode,
  };
}

/** Size in the unit that keeps the number readable: 812 B, 176.4 KB, 1.2 MB. */
function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Stateless driver over the event log; the turn count restores from the log. */
async function driveLoop(log: EventLog, deps: LoopDeps, initialPrompt?: string): Promise<Termination> {
  const sessionId = deps.sessionId ?? randomUUID();
  const hookInfo = {
    sessionId,
    transcriptPath: deps.transcriptPath ?? "",
    cwd: deps.config.cwd,
    permissionMode: deps.getPlanMode?.() ? "plan" : "default",
  };
  const detector = new RepeatLoopDetector(deps.loopThreshold ?? 3);
  const backend =
    deps.backend ??
    backendForContext({
      cwd: deps.config.cwd,
      ...(deps.config.sandbox !== undefined ? { sandbox: deps.config.sandbox } : {}),
    });
  const ctx: ToolContext = {
    cwd: deps.config.cwd,
    sessionId,
    backend,
    ...(deps.config.sandbox ? { sandbox: deps.config.sandbox } : {}),
    ...(deps.signal ? { signal: deps.signal } : {}),
  };
  const allTools = deps.registry.list();
  let toolsPlanMode = deps.getPlanMode?.() ?? false;
  // Plan-only tools are hidden from the model outside plan mode while staying in
  // the registry, so hallucinated calls get a tool error instead of aborting the run.
  let tools = toolsPlanMode ? allTools : allTools.filter((t) => t.requiresPlanMode !== true);
  // Tool schemas only change when plan mode toggles; size them again on a toggle.
  let toolsBytes = Buffer.byteLength(JSON.stringify(tools));
  let turns = log.events.filter((e) => e.type === "assistant").length;
  const hooks = deps.hooks ?? [];
  const runCtx: RunContext = { config: deps.config };
  const calibrator = new BudgetCalibrator();
  const budgetSummarizer =
    deps.config.contextWindowTokens !== undefined ? new ModelSummarizer(deps.model) : undefined;

  if (!deps.skipSessionStart) {
    await deps.hostHooks?.sessionStart?.({ ...hookInfo, resumed: deps.resumed ?? false });
  }
  await runBeforeRun(hooks, runCtx);

  let usageTotal: TokenUsage | undefined;
  let stopHookActive = false;
  let stopHookBlocks = 0;
  let lengthNudges = 0;

  const terminate = async (term: Termination, stopChecked = false): Promise<Termination> => {
    const final: Termination = usageTotal ? { ...term, usage: usageTotal } : term;
    log.append({ type: "termination", term: final });
    if (!stopChecked) {
      await deps.hostHooks?.stop?.(hookInfo, final, stopHookActive);
    }
    await runAfterRun(hooks, runCtx, final);
    return final;
  };

  if (initialPrompt !== undefined) {
    const submitted = await deps.hostHooks?.userPromptSubmit?.(hookInfo, initialPrompt);
    if (submitted?.block) {
      return await terminate({
        reason: "error",
        turns: 0,
        lastOutput: submitted.reason ?? "prompt blocked by UserPromptSubmit hook",
      });
    }
  }

  while (true) {
    if (deps.signal?.aborted) {
      return await terminate({ reason: "aborted", turns, lastOutput: "aborted by user" });
    }
    const planModeNow = deps.getPlanMode?.() ?? false;
    if (planModeNow !== toolsPlanMode) {
      toolsPlanMode = planModeNow;
      tools = planModeNow ? allTools : allTools.filter((t) => t.requiresPlanMode !== true);
      toolsBytes = Buffer.byteLength(JSON.stringify(tools));
    }
    const session: Session = { id: sessionId, config: deps.config, messages: log.replayMessages(), turns };
    let messages = await deps.assembler.build(session, tools);
    // An active compressor summarises history with the same model: its tokens
    // are real spend and belong in the log and the run total.
    const assembledUsage = deps.assembler.takeUsage?.();
    if (assembledUsage) {
      log.append({ type: "usage", usage: assembledUsage });
      usageTotal = usageTotal ? addUsage(usageTotal, assembledUsage) : assembledUsage;
    }

    // Pre-request token budget (design 16 §2): trim, drop, compress or fail
    // closed before sending a request the window cannot hold. Off when no
    // context window is configured, so an unconfigured run is unchanged.
    let budgetAction: BudgetAction = "none";
    let budgetEstimated: number | undefined;
    let budgetAvailable: number | undefined;
    if (deps.config.contextWindowTokens !== undefined) {
      budgetAvailable = availableTokens(deps.config.contextWindowTokens, deps.config.maxOutputTokens);
      const decision = await applyBudget({
        messages,
        tools,
        available: budgetAvailable,
        calibrator,
        ...(budgetSummarizer ? { summarizer: budgetSummarizer } : {}),
      });
      messages = decision.messages;
      budgetAction = decision.action;
      budgetEstimated = decision.estimated;
      log.append({
        type: "budget",
        estimated: decision.estimated,
        available: decision.available,
        action: decision.action,
        droppedMessages: decision.droppedMessages,
        droppedChars: decision.droppedChars,
        factor: calibrator.factor,
      });
      if (decision.summarizerUsage) {
        log.append({ type: "usage", usage: decision.summarizerUsage });
        usageTotal = usageTotal ? addUsage(usageTotal, decision.summarizerUsage) : decision.summarizerUsage;
      }
      if (decision.action === "abort") {
        return await terminate({
          reason: "error",
          turns,
          lastOutput:
            `context budget exceeded: estimated ${decision.estimated} > available ${decision.available} ` +
            `(window ${deps.config.contextWindowTokens}, reserve ${deps.config.maxOutputTokens}, ` +
            `margin ${DEFAULT_BUDGET_SAFETY_MARGIN}, messages ${decision.messages.length})`,
        });
      }
    }
    const turnCtx: TurnContext = { turns: turns + 1, messages };
    await runBeforeTurn(hooks, turnCtx);

    // Diagnostics for the request about to be made: how long the model took
    // and how large the payload was. A `fetch failed` on a 180 KB request at
    // turn 30 means something different from one on the first turn, and only
    // the log can tell the two apart.
    const requestBytes = Buffer.byteLength(JSON.stringify(messages)) + toolsBytes;
    const callStarted = Date.now();
    let msg: Message;
    try {
      if (deps.onDelta && deps.model.generateStream) {
        msg = await deps.model.generateStream(messages, tools, deps.onDelta, deps.signal);
      } else {
        msg = await deps.model.generate(messages, tools, deps.signal);
      }
    } catch (e) {
      if (deps.signal?.aborted || (e as Error).name === "AbortError") {
        return await terminate({ reason: "aborted", turns, lastOutput: "aborted by user" });
      }
      appendModelAudit(log, deps.model);
      const elapsedMs = Date.now() - callStarted;
      const detail = describeError(e);
      const failedModel = deps.model.lastModel;
      log.append({
        type: "model_call",
        elapsedMs,
        requestBytes,
        ok: false,
        ...(failedModel !== undefined ? { model: failedModel } : {}),
        error: detail,
      });
      // The cause chain is the diagnosis: "fetch failed" alone cannot tell a
      // timeout on an oversized request from a reset connection.
      return await terminate({
        reason: "error",
        turns,
        lastOutput: `${detail} (${elapsedMs}ms into a ~${sizeLabel(requestBytes)} request, ${messages.length} messages)`,
      });
    }
    await runAfterTurn(hooks, turnCtx);

    appendModelAudit(log, deps.model);
    const usedModel = deps.model.lastModel;
    log.append({
      type: "model_call",
      elapsedMs: Date.now() - callStarted,
      requestBytes,
      ok: true,
      ...(usedModel !== undefined ? { model: usedModel } : {}),
    });

    // Token accounting: the adapter reports usage for the call it just made.
    const used = deps.model.lastUsage;
    if (used) {
      log.append({
        type: "usage",
        usage: used,
        ...(usedModel !== undefined ? { model: usedModel } : {}),
      });
      usageTotal = usageTotal ? addUsage(usageTotal, used) : used;
      if (budgetEstimated !== undefined && budgetAvailable !== undefined && used.promptTokens > 0) {
        calibrator.observe(budgetEstimated, used.promptTokens);
        log.append({
          type: "budget",
          estimated: budgetEstimated,
          actual: used.promptTokens,
          available: budgetAvailable,
          action: budgetAction,
          droppedMessages: 0,
          droppedChars: 0,
          factor: calibrator.factor,
        });
      }
    }

    log.append({ type: "assistant", message: msg });
    turns += 1;

    const calls = msg.toolCalls ?? [];
    if (msg.finishReason !== "length") lengthNudges = 0;
    if (calls.length === 0) {
      const steering = await deps.getSteeringMessages?.();
      if (steering && steering.length > 0) {
        for (const s of steering) {
          const submitted = await deps.hostHooks?.userPromptSubmit?.(hookInfo, s.content);
          if (submitted?.block) {
            return await terminate({
              reason: "error",
              turns,
              lastOutput: submitted.reason ?? "steering prompt blocked by UserPromptSubmit hook",
            });
          }
          log.append({ type: "steering", message: s });
        }
        continue;
      }
      // Output-token truncation with zero tool calls (AU-157): the reply was cut
      // off by maxOutputTokens mid-text (often a long design/plan essay) and the
      // model never acted. Reporting it as clean completion abandons the task at
      // the truncation point. Nudge it to act concisely with tools/edits instead,
      // bounded by MAX_LENGTH_NUDGES, maxTurns and caller abort. (Tool-call turns
      // with finishReason === "length" are already guarded below.)
      if (
        msg.finishReason === "length" &&
        lengthNudges < MAX_LENGTH_NUDGES &&
        turns < deps.config.maxTurns &&
        !deps.signal?.aborted
      ) {
        lengthNudges += 1;
        log.append({
          type: "steering",
          message: {
            role: "user",
            content:
              "Your previous reply hit the output token limit and was cut off before finishing. " +
              "Stop writing long design or plan prose; act directly with tool calls and file edits. " +
              "Keep each reply concise and continue until the requested changes are implemented and verified.",
          },
        });
        continue;
      }
      const completed: Termination = { reason: "completed", turns, lastOutput: msg.content };
      const final: Termination = usageTotal ? { ...completed, usage: usageTotal } : completed;
      const stopDecision = await deps.hostHooks?.stop?.(hookInfo, final, stopHookActive);
      if (
        stopDecision?.block &&
        stopHookBlocks < MAX_STOP_HOOK_BLOCKS &&
        turns < deps.config.maxTurns &&
        !deps.signal?.aborted
      ) {
        stopHookBlocks += 1;
        stopHookActive = true;
        const reason = stopDecision.reason?.trim();
        log.append({
          type: "steering",
          message: {
            role: "user",
            content: reason
              ? `Stop hook feedback: ${reason}`
              : "Stop hook blocked stopping; continue working until the task is complete.",
          },
        });
        continue;
      }
      return await terminate(completed, true);
    }

    if (detector.feed(msg)) {
      return await terminate({ reason: "loop_detected", turns, lastOutput: msg.content, artifactPath: ctx.cwd });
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
        return await terminate({ reason: "max_turns", turns, lastOutput: msg.content, artifactPath: ctx.cwd });
      }
      continue;
    }

    // M1 serial execution: at most one tool call per turn (ADR-0002).
    const call = calls[0]!;
    if (!deps.registry.isAllowed(call.name)) {
      return await terminate({ reason: "error", turns, lastOutput: `tool not allowed: ${call.name}` });
    }

    // Effect sandwich: record intent before execution, settle after (M3-3).
    const effectId = randomUUID();
    log.append({ type: "tool_intent", call, effectId });
    deps.onToolStart?.(call);
    ctx.turn = turns;
    ctx.planMode = deps.getPlanMode?.() ?? false;
    if (deps.planSessionId !== undefined) ctx.planSessionId = deps.planSessionId;
    const result = await deps.executor.run(call, ctx);
    result.effectId = effectId;
    log.append({ type: "tool_settled", call, effectId, result });
    deps.onToolSettle?.(call, result);

    // One call per turn (ADR-0002) still means one reply per call: the calls
    // that did not run get an explicit tool_error, right after the result of
    // the one that did. Otherwise the next request carries tool_calls with no
    // matching results, which strict gateways reject (`tool_call_id is not
    // found`), and the model never learns that the calls were dropped.
    for (const skipped of calls.slice(1)) {
      log.append({
        type: "tool_error",
        call: skipped,
        effectId: randomUUID(),
        error: `Tool call "${skipped.name}" was not executed: only one tool call runs per turn. Re-issue it.`,
      });
    }

    // Verify-on-edit (Aider reflected_message): after a successful write or
    // in-place edit, run the configured verify command and feed its outcome back
    // so the agent sees the lint/test result instead of having to remember it.
    const rewroteAFile = call.name === "write_file" || call.name === "edit_file";
    if (rewroteAFile && result.ok) {
      // Diagnostics first (immediate), then verify: both land before the next
      // model request; neither failure can roll back or fail the edit.
      const editedPath = typeof call.arguments.path === "string" ? call.arguments.path : undefined;
      if (deps.diagnostics && editedPath !== undefined) {
        try {
          const d = await deps.diagnostics.diagnose(editedPath, deps.signal);
          if (d) {
            log.append({
              type: "diagnostics",
              path: editedPath,
              server: d.server,
              diagnostics: d.diagnostics,
              total: d.total,
              ...(d.timedOut ? { timedOut: true } : {}),
              ...(d.error !== undefined ? { error: d.error } : {}),
            });
          }
        } catch (err) {
          log.append({
            type: "diagnostics",
            path: editedPath,
            server: "lsp",
            diagnostics: [],
            total: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (deps.verifyCommand) {
        const v = await runVerifyCommand(deps.verifyCommand, ctx.cwd, ctx.backend ?? backend, deps.signal);
        log.append({ type: "verify", command: deps.verifyCommand, stdout: v.stdout, stderr: v.stderr, exitCode: v.exitCode });
      }
    }

    if (deps.signal?.aborted) {
      return await terminate({ reason: "aborted", turns, lastOutput: "aborted by user" });
    }

    if (turns >= deps.config.maxTurns) {
      return await terminate({ reason: "max_turns", turns, lastOutput: msg.content, artifactPath: ctx.cwd });
    }
  }
}
