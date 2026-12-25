import type { CliArgs } from "./args.js";
import type { LoopDeps } from "../loop/loop.js";
import { runAgentLoop, resumeAgentLoop } from "../loop/loop.js";
import { SessionStore } from "../host/session/store.js";
import {
  PlanController,
  PlanStore,
  executePlan,
  planSummary,
  type Plan,
  type PlanStep,
} from "../plan/plan.js";
import {
  CheckpointStore,
  formatCheckpointDiff,
} from "../checkpoint/checkpoint.js";

function words(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

function print(value: unknown, json: boolean): void {
  process.stdout.write(`${json ? JSON.stringify(value, null, 2) : typeof value === "string" ? value : String(value)}\n`);
}

/** Returns false only for `plan execute`, which needs a model runtime. */
export async function runPlanManagementCommand(args: CliArgs, cwd: string): Promise<boolean> {
  if (args.command !== "plan") return true;
  const [action, id, ...extra] = words(args.goal);
  const store = new PlanStore(cwd);
  if (action === "list" && !id) {
    const plans = await store.list();
    print(args.json ? plans : plans.length ? plans.map(planSummary).join("\n\n") : "no plans", args.json);
    return true;
  }
  if (action === "show" && id && extra.length === 0) {
    print(args.json ? await store.load(id) : planSummary(await store.load(id)), args.json);
    return true;
  }
  if (action === "approve" && id && extra.length === 0) {
    const plan = await store.approve(id);
    print(args.json ? plan : `${planSummary(plan)}\nApproved; run: auriga plan execute ${plan.id}`, args.json);
    return true;
  }
  if (action === "execute" && id && extra.length === 0) return false;
  process.stderr.write("Usage: auriga plan list | show <id> | approve <id> | execute <id>\n");
  process.exitCode = 2;
  return true;
}

export async function runCheckpointCommand(args: CliArgs, cwd: string): Promise<void> {
  const [action, id, ...extra] = words(args.goal);
  const store = new CheckpointStore(cwd);
  if (action === "create" && !id) {
    const manifest = await store.create();
    print(args.json ? manifest : `checkpoint ${manifest.id}: ${manifest.files.length} file(s), ${manifest.skipped.length} skipped`, args.json);
    return;
  }
  if (action === "list" && !id) {
    const manifests = await store.list();
    print(args.json ? manifests : manifests.length
      ? manifests.map((item) => `${item.id}  ${item.createdAt}  ${item.files.length} file(s)`).join("\n")
      : "no checkpoints", args.json);
    return;
  }
  if (action === "show" && id && extra.length === 0) {
    const manifest = await store.load(id);
    const diff = await store.diff(id);
    print(args.json ? { manifest, diff } : `${manifest.id}  ${manifest.createdAt}\n${formatCheckpointDiff(diff)}`, args.json);
    return;
  }
  if (action === "restore" && id && extra.length === 0) {
    if (!args.out) {
      process.stderr.write("auriga checkpoint restore requires --out <new-or-empty-directory>\n");
      process.exitCode = 2;
      return;
    }
    const diff = await store.diff(id);
    if (!args.json) process.stdout.write(`${formatCheckpointDiff(diff)}\n`);
    const result = await store.restore(id, args.out);
    print(args.json ? { ...result, diff } : `restored ${result.files} file(s) to ${result.destination} (workspace unchanged)`, args.json);
    return;
  }
  process.stderr.write("Usage: auriga checkpoint create | list | show <id> | restore <id> --out <dir>\n");
  process.exitCode = 2;
}

function stepGoal(step: PlanStep, plan: Plan): string {
  return [
    `Execute approved plan ${plan.id}, step ${step.id}: ${step.title}`,
    step.detail ? `Details: ${step.detail}` : "",
    step.allowedPaths.length ? `Only modify these paths: ${step.allowedPaths.join(", ")}` : "Respect the plan's allowed paths.",
    `Plan verification commands: ${plan.verificationCommands.join("; ") || "(none)"}`,
    "Stop when this step is complete. Do not start later steps.",
  ].filter(Boolean).join("\n");
}

export async function runPlanExecuteCommand(
  args: CliArgs,
  deps: LoopDeps,
  controller: PlanController,
): Promise<void> {
  const id = words(args.goal)[1];
  if (!id) throw new Error("Usage: auriga plan execute <id>");
  const store = controller.store;
  const checkpoints = new CheckpointStore(deps.config.cwd);
  const sessions = new SessionStore({ cwd: deps.config.cwd });
  controller.current = await store.load(id);
  controller.mode = "execute";
  if (controller.current.steps.every((step) => step.status === "done")) {
    print(controller.current, args.json);
    return;
  }
  const plan = await executePlan(store, id, async (step, current) => {
    const resumeId = step.sessionId;
    const existing = resumeId ? sessions.load(resumeId) : undefined;
    if (existing && resumeId) {
      const last = [...existing.events].reverse().find((event) => event.type === "termination");
      if (last?.type === "termination" && last.term.reason === "completed") return { ok: true, reason: "completed" };
      const priorTurns = existing.events.filter((event) => event.type === "assistant").length;
      const term = await resumeAgentLoop({
        ...deps,
        log: existing,
        sessionId: resumeId,
        transcriptPath: sessions.pathFor(resumeId),
        config: { ...deps.config, maxTurns: priorTurns + args.maxTurns },
        getPlanMode: () => false,
      });
      return { ok: term.reason === "completed", reason: term.reason, ...(term.reason === "aborted" ? { resumable: true } : {}) };
    }
    const created = sessions.create();
    step.sessionId = created.id;
    await store.save(current);
    const term = await runAgentLoop(stepGoal(step, current), {
      ...deps,
      log: created.log,
      sessionId: created.id,
      transcriptPath: created.path,
      config: { ...deps.config, maxTurns: args.maxTurns },
      getPlanMode: () => false,
    });
    return { ok: term.reason === "completed", reason: term.reason, ...(term.reason === "aborted" ? { resumable: true } : {}) };
  }, async (current) => {
    const checkpoint = await checkpoints.create(current);
    if (!args.json) process.stderr.write(`[checkpoint] ${checkpoint.id}\n`);
    return { id: checkpoint.id, createdAt: checkpoint.createdAt };
  });
  print(args.json ? plan : planSummary(plan), args.json);
  if (plan.status !== "completed") process.exitCode = 1;
}
