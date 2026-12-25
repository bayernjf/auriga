import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PlanController,
  PlanPermission,
  PlanStore,
  executePlan,
  validatePlanDraft,
  type PlanDraft,
} from "../src/plan/plan.js";
import { PlanModeAssembler } from "../src/plan/assembler.js";
import { updatePlanTool } from "../src/plan/tool.js";
import { FullReplayAssembler, type Session } from "../src/session.js";
import type { Permission, Tool, ToolCall, ToolContext } from "../src/types.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "auriga-plan-")));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const draft: PlanDraft = {
  goal: "Add a feature",
  steps: [
    { title: "Inspect", detail: "Read the code", allowedPaths: ["src/**"] },
    { title: "Implement", allowedPaths: ["src/feature.ts"], verification: ["npm test"] },
  ],
  risks: ["May touch shared types"],
  verificationCommands: ["npm run typecheck"],
  allowedPaths: ["src/**"],
};

function allowAll(): Permission {
  return { check: () => ({ allowed: true }) };
}
const ctx: ToolContext = { cwd: "/work", planMode: true };
const call: ToolCall = { id: "c1", name: "write_file", arguments: { path: "a.ts", content: "x" } };
const readTool: Tool = { name: "read_file", description: "", inputSchema: {}, dangerLevel: 0, execute: async () => ({ ok: true, output: "", truncated: false }) };
const writeTool: Tool = { name: "write_file", description: "", inputSchema: {}, dangerLevel: 1, execute: async () => ({ ok: true, output: "", truncated: false }) };

describe("plan validation and store", () => {
  it("validates structured plans and rejects malformed input", () => {
    expect(validatePlanDraft(draft).steps).toHaveLength(2);
    expect(() => validatePlanDraft({ goal: "", steps: [] })).toThrow(/goal/);
    expect(() => validatePlanDraft({ goal: "x", steps: [{ title: "" }] })).toThrow(/title/);
    expect(() => validatePlanDraft({ goal: "x", steps: [{ title: "a", allowedPaths: "src" }] })).toThrow(/allowedPaths/);
  });

  it("persists drafts, lists them, and requires approval before execution", async () => {
    const store = new PlanStore(tempDir());
    const plan = await store.create(draft, "plan-test");
    expect(plan.status).toBe("draft");
    expect(plan.steps.map((step) => step.status)).toEqual(["pending", "pending"]);
    expect((await store.list()).map((item) => item.id)).toEqual(["plan-test"]);
    await expect(executePlan(store, plan.id, async () => ({ ok: true, reason: "ok" }))).rejects.toThrow(/approved/);
    const approved = await store.approve(plan.id);
    expect(approved.status).toBe("approved");
    expect(approved.approvedAt).toBeTruthy();
  });
});

describe("PlanPermission", () => {
  it("blocks real workspace writes through the executor while planning", async () => {
    const cwd = tempDir();
    const registry = new MapToolRegistry();
    registry.register(writeFileTool);
    const executor = new DefaultToolExecutor(registry, 1000, new PlanPermission(allowAll(), () => true));
    const result = await executor.run(call, { cwd, planMode: true });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("plan mode is read-only");
    expect(existsSync(join(cwd, "a.ts"))).toBe(false);
  });

  it("allows only D0 tools and update_plan while planning, even if fallback allows all", async () => {
    let mode = true;
    const permission = new PlanPermission(allowAll(), () => mode);
    expect((await permission.check(readTool, { ...call, name: "read_file" }, ctx)).allowed).toBe(true);
    expect((await permission.check({ ...readTool, name: "update_plan" }, call, ctx)).allowed).toBe(true);
    const denied = await permission.check(writeTool, call, ctx);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("plan mode is read-only");
    expect((await permission.check({ ...readTool, name: "run_shell", dangerLevel: 3 }, call, ctx)).allowed).toBe(false);
    mode = false;
    expect((await permission.check(writeTool, call, ctx)).allowed).toBe(true);
  });
});

describe("plan tooling and assembler", () => {
  function session(cwd: string): Session {
    return { id: "s", config: { cwd, maxTurns: 5, maxOutputTokens: 1000 }, messages: [{ role: "user", content: "goal" }], turns: 0 };
  }

  it("update_plan writes a draft only in plan mode", async () => {
    const cwd = tempDir();
    const controller = new PlanController(new PlanStore(cwd));
    const tool = updatePlanTool(controller);
    const denied = await tool.execute({ plan: draft }, { cwd, planMode: false });
    expect(denied.ok).toBe(false);
    const result = await tool.execute({ plan: draft }, { cwd, planMode: true });
    expect(result.ok).toBe(true);
    expect(controller.current?.id).toBeTruthy();
    expect((await controller.store.load(controller.current!.id)).steps[0]?.allowedPaths).toEqual(["src/**"]);
  });

  it("adds plan instructions only while plan mode is active", async () => {
    const controller = new PlanController(new PlanStore(tempDir()));
    const assembler = new PlanModeAssembler(new FullReplayAssembler("base"), controller);
    const normal = await assembler.build(session(controller.store.root), []);
    controller.mode = "plan";
    const planning = await assembler.build(session(controller.store.root), []);
    expect(String(normal[0]?.content)).not.toContain("PLAN MODE");
    expect(String(planning[0]?.content)).toContain("PLAN MODE");
    expect(String(planning[0]?.content)).toContain("update_plan");
  });
});

describe("executePlan", () => {
  it("skips done steps and records running/done transitions", async () => {
    const store = new PlanStore(tempDir());
    const plan = await store.create(draft, "plan-run");
    await store.approve(plan.id);
    const approved = await store.load(plan.id);
    approved.steps[0]!.status = "done";
    await store.save(approved);
    const seen: string[] = [];
    const result = await executePlan(store, plan.id, async (step) => {
      seen.push(`${step.id}:${step.status}`);
      return { ok: true, reason: "ok" };
    });
    expect(seen).toEqual(["step-2:running"]);
    expect(result.status).toBe("completed");
    expect(result.steps.map((step) => step.status)).toEqual(["done", "done"]);
  });

  it("leaves interrupted steps running so the same session can resume", async () => {
    const store = new PlanStore(tempDir());
    const plan = await store.create(draft, "plan-resume");
    await store.approve(plan.id);
    const result = await executePlan(store, plan.id, async () => ({ ok: false, reason: "aborted", resumable: true }));
    expect(result.status).toBe("executing");
    expect(result.steps[0]?.status).toBe("running");
    const resumed = await executePlan(store, plan.id, async () => ({ ok: true, reason: "ok" }));
    expect(resumed.status).toBe("completed");
  });

  it("marks a thrown step failure as blocked instead of leaving it running", async () => {
    const cwd = tempDir();
    const store = new PlanStore(cwd);
    const plan = await store.create(draft, "plan-error");
    await store.approve(plan.id);
    const result = await executePlan(store, plan.id, async () => { throw new Error("boom"); });
    expect(result.status).toBe("blocked");
    expect(result.steps[0]!.status).toBe("blocked");
    expect(result.steps[0]!.error).toContain("boom");
  });

  it("marks a failed step and the plan blocked", async () => {
    const store = new PlanStore(tempDir());
    const plan = await store.create(draft, "plan-blocked");
    await store.approve(plan.id);
    const result = await executePlan(store, plan.id, async () => ({ ok: false, reason: "error" }));
    expect(result.status).toBe("blocked");
    expect(result.steps[0]?.status).toBe("blocked");
  });
});
