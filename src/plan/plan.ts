import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Permission, PermissionDecision, Tool, ToolCall, ToolContext } from "../types.js";

export type PlanStatus = "draft" | "approved" | "executing" | "completed" | "blocked";
export type PlanStepStatus = "pending" | "running" | "done" | "blocked";

export interface PlanStep {
  id: string;
  title: string;
  detail: string;
  status: PlanStepStatus;
  allowedPaths: string[];
  verification: string[];
  /** Session log owned by this step, so an interrupted step can resume exactly. */
  sessionId?: string;
  /** Failure detail when the step is blocked. */
  error?: string;
}

export interface Plan {
  version: 1;
  id: string;
  goal: string;
  status: PlanStatus;
  steps: PlanStep[];
  risks: string[];
  verificationCommands: string[];
  allowedPaths: string[];
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
}

export interface PlanDraft {
  goal: string;
  steps: Array<{
    title: string;
    detail?: string;
    allowedPaths?: string[];
    verification?: string[];
  }>;
  risks?: string[];
  verificationCommands?: string[];
  allowedPaths?: string[];
}

export interface CheckpointRef {
  id: string;
  createdAt: string;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${field} must be an array of strings`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}

export function validatePlanDraft(input: unknown): PlanDraft {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("plan must be an object");
  const value = input as Record<string, unknown>;
  if (typeof value.goal !== "string" || !value.goal.trim()) throw new Error("plan.goal must be a non-empty string");
  if (!Array.isArray(value.steps) || value.steps.length === 0) throw new Error("plan.steps must contain at least one step");
  const steps = value.steps.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`plan.steps[${index}] must be an object`);
    const step = raw as Record<string, unknown>;
    if (typeof step.title !== "string" || !step.title.trim()) throw new Error(`plan.steps[${index}].title must be a non-empty string`);
    if (step.detail !== undefined && typeof step.detail !== "string") throw new Error(`plan.steps[${index}].detail must be a string`);
    return {
      title: step.title.trim(),
      ...(step.detail !== undefined ? { detail: step.detail.trim() } : {}),
      ...(step.allowedPaths !== undefined ? { allowedPaths: stringList(step.allowedPaths, `plan.steps[${index}].allowedPaths`) } : {}),
      ...(step.verification !== undefined ? { verification: stringList(step.verification, `plan.steps[${index}].verification`) } : {}),
    };
  });
  return {
    goal: value.goal.trim(),
    steps,
    risks: stringList(value.risks, "plan.risks"),
    verificationCommands: stringList(value.verificationCommands, "plan.verificationCommands"),
    allowedPaths: stringList(value.allowedPaths, "plan.allowedPaths"),
  };
}

export class PlanStore {
  readonly root: string;
  constructor(cwd: string) {
    this.root = join(cwd, ".auriga", "plans");
  }
  path(id: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`invalid plan id: ${id}`);
    return join(this.root, `${id}.json`);
  }
  async save(plan: Plan): Promise<void> {
    plan.updatedAt = new Date().toISOString();
    await mkdir(this.root, { recursive: true });
    const temp = `${this.path(plan.id)}.tmp`;
    await writeFile(temp, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    await rename(temp, this.path(plan.id));
  }
  async load(id: string): Promise<Plan> {
    const plan = JSON.parse(await readFile(this.path(id), "utf8")) as Plan;
    if (plan.version !== 1 || !Array.isArray(plan.steps)) throw new Error(`invalid plan file: ${id}`);
    return plan;
  }
  async list(): Promise<Plan[]> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return [];
    }
    const plans: Plan[] = [];
    for (const name of names.sort().reverse()) {
      if (!name.endsWith(".json")) continue;
      try {
        plans.push(await this.load(name.slice(0, -5)));
      } catch {
        // A broken plan must not hide the healthy ones.
      }
    }
    return plans;
  }
  async create(draft: PlanDraft, id = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`): Promise<Plan> {
    const now = new Date().toISOString();
    const plan: Plan = {
      version: 1,
      id,
      goal: draft.goal,
      status: "draft",
      steps: draft.steps.map((step, index) => ({
        id: `step-${index + 1}`,
        title: step.title,
        detail: step.detail ?? "",
        status: "pending",
        allowedPaths: step.allowedPaths ?? draft.allowedPaths ?? [],
        verification: step.verification ?? [],
      })),
      risks: draft.risks ?? [],
      verificationCommands: draft.verificationCommands ?? [],
      allowedPaths: draft.allowedPaths ?? [],
      createdAt: now,
      updatedAt: now,
    };
    await this.save(plan);
    return plan;
  }
  async approve(id: string): Promise<Plan> {
    const plan = await this.load(id);
    if (plan.status !== "draft" && plan.status !== "blocked") throw new Error(`plan ${id} is ${plan.status}; only a draft or blocked plan can be approved`);
    plan.status = "approved";
    plan.approvedAt = new Date().toISOString();
    await this.save(plan);
    return plan;
  }
}

/** Dynamic gate: plan mode allows read-only tools plus the plan-state tool. */
export class PlanPermission implements Permission {
  constructor(
    private readonly fallback: Permission,
    private readonly isPlanMode: () => boolean,
  ) {}
  check(tool: Tool, call: ToolCall, ctx: ToolContext): PermissionDecision | Promise<PermissionDecision> {
    if (!this.isPlanMode()) return this.fallback.check(tool, call, ctx);
    if (tool.name === "update_plan" || tool.dangerLevel === 0) return this.fallback.check(tool, call, ctx);
    return {
      allowed: false,
      reason: `plan mode is read-only: tool "${tool.name}" requires danger level ${tool.dangerLevel ?? 3}; approve the plan before executing writes or shell commands`,
    };
  }
}

export class PlanController {
  mode: "plan" | "execute" = "execute";
  current?: Plan;
  constructor(readonly store: PlanStore) {}
  async update(draft: PlanDraft): Promise<Plan> {
    // A plan is immutable after approval unless a human explicitly re-opens it;
    // this keeps an executing plan from being rewritten under the runner.
    if (this.current && this.current.status !== "draft") throw new Error(`cannot replace a ${this.current.status} plan`);
    this.current = await this.store.create(draft, this.current?.id);
    return this.current;
  }
}

export function planSummary(plan: Plan): string {
  const lines = [
    `Plan ${plan.id} [${plan.status}]`,
    `Goal: ${plan.goal}`,
    `Allowed paths: ${plan.allowedPaths.length ? plan.allowedPaths.join(", ") : "(not specified)"}`,
    `Risks: ${plan.risks.length ? plan.risks.join("; ") : "(none declared)"}`,
    `Verification: ${plan.verificationCommands.length ? plan.verificationCommands.join("; ") : "(none declared)"}`,
    "Steps:",
  ];
  for (const step of plan.steps) {
    lines.push(`  ${step.id} [${step.status}] ${step.title}`);
    if (step.error) lines.push(`    ${step.error}`);
  }
  return lines.join("\n");
}

export interface PlanStepResult {
  ok: boolean;
  reason: string;
  /** Aborted/interrupted steps remain running so the same session can resume. */
  resumable?: boolean;
}

/** Executes pending/running steps in order; done steps are never repeated. */
export async function executePlan(
  store: PlanStore,
  id: string,
  runStep: (step: PlanStep, plan: Plan) => Promise<PlanStepResult>,
  onCheckpoint?: (plan: Plan) => Promise<CheckpointRef>,
): Promise<Plan> {
  const plan = await store.load(id);
  if (plan.status !== "approved" && plan.status !== "executing" && plan.status !== "blocked") {
    throw new Error(`plan ${id} must be approved before execution (current: ${plan.status})`);
  }
  plan.status = "executing";
  await store.save(plan);
  await onCheckpoint?.(plan);
  for (const step of plan.steps) {
    if (step.status === "done") continue;
    step.status = "running";
    await store.save(plan);
    let result: PlanStepResult;
    try {
      result = await runStep(step, plan);
    } catch (err) {
      step.status = "blocked";
      step.error = err instanceof Error ? err.message : String(err);
      plan.status = "blocked";
      await store.save(plan);
      return plan;
    }
    if (result.ok) step.status = "done";
    else if (result.resumable) {
      step.status = "running";
      plan.status = "executing";
      await store.save(plan);
      return plan;
    } else {
      step.status = "blocked";
      step.error = result.reason;
      plan.status = "blocked";
      await store.save(plan);
      return plan;
    }
    await store.save(plan);
    await onCheckpoint?.(plan);
  }
  plan.status = plan.steps.every((step) => step.status === "done") ? "completed" : "blocked";
  await store.save(plan);
  return plan;
}
