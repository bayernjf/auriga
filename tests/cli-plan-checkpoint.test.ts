import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, type CliArgs } from "../src/cli/args.js";
import type { Permission } from "../src/types.js";
import { runPlanExecuteCommand } from "../src/cli/plan-checkpoint.js";
import { buildRuntime } from "../src/host/runtime.js";
import { MockAdapter } from "../src/model/mock.js";
import { SessionStore } from "../src/host/session/store.js";
import { PlanController, PlanStore, type PlanDraft } from "../src/plan/plan.js";
import { isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "auriga-plan-cli-")));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const draft: PlanDraft = { goal: "CLI plan", steps: [{ title: "Inspect" }, { title: "Implement" }] };

function allowAll(): Permission {
  return { check: () => ({ allowed: true }) };
}

describe("plan/checkpoint CLI", () => {
  it("lists, shows and approves a stored plan", async () => {
    const cwd = tempDir();
    const home = makeTempDir("auriga-plan-home-");
    dirs.push(home);
    const plan = await new PlanStore(cwd).create(draft, "plan-cli");
    const env = isolatedEnv(home);
    const listed = await runCli(["plan", "list"], env, cwd);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain("plan-cli");
    const shown = await runCli(["plan", "show", "plan-cli", "--json"], env, cwd);
    expect(JSON.parse(shown.stdout).steps).toHaveLength(2);
    const approved = await runCli(["plan", "approve", "plan-cli"], env, cwd);
    expect(approved.code).toBe(0);
    expect(approved.stdout).toContain("Approved");
    expect((await new PlanStore(cwd).load(plan.id)).status).toBe("approved");
  });

  it("creates, shows and restores a checkpoint without touching the workspace", async () => {
    const cwd = tempDir();
    const home = makeTempDir("auriga-cp-home-");
    dirs.push(home);
    writeFileSync(join(cwd, "a.ts"), "before\n");
    const env = isolatedEnv(home);
    const created = await runCli(["checkpoint", "create", "--json"], env, cwd);
    expect(created.code).toBe(0);
    const id = JSON.parse(created.stdout).id as string;
    writeFileSync(join(cwd, "a.ts"), "after\n");
    const shown = await runCli(["checkpoint", "show", id], env, cwd);
    expect(shown.stdout).toContain("modified: 1");
    const output = join(tempDir(), "restored");
    const restored = await runCli(["checkpoint", "restore", id, "--out", output], env, cwd);
    expect(restored.code).toBe(0);
    expect(readFileSync(join(output, "a.ts"), "utf8")).toBe("before\n");
    expect(readFileSync(join(cwd, "a.ts"), "utf8")).toBe("after\n");
    const refused = await runCli(["checkpoint", "restore", id, "--out", output], env, cwd);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("non-empty");
  });

  it("resumes an interrupted step without repeating its settled side effect", async () => {
    const cwd = tempDir();
    const previousHome = process.env.HOME;
    process.env.HOME = tempDir();
    onTestFinished(() => {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    });
    const store = new PlanStore(cwd);
    const plan = await store.create(draft, "plan-resume");
    await store.approve(plan.id);
    const model = new MockAdapter([
      { role: "assistant", content: "", toolCalls: [{ id: "append-1", name: "run_shell", arguments: { command: "printf A >> a.txt" } }] },
      { role: "assistant", content: "step one done" },
      { role: "assistant", content: "", toolCalls: [{ id: "append-2", name: "run_shell", arguments: { command: "printf B >> b.txt" } }] },
      { role: "assistant", content: "step two done" },
    ]);
    const runtime = buildRuntime({ cwd, maxTurns: 5, maxOutputTokens: 1000, dangerLevel: 3, permission: allowAll(), model });
    const deps = {
      assembler: runtime.assembler,
      model: runtime.model,
      registry: runtime.registry,
      executor: runtime.executor,
      config: runtime.config,
    };
    const args: CliArgs = parseArgs(["plan", "execute", plan.id, "--json", "-C", cwd]);
    const controller = new PlanController(store);
    const firstAbort = new AbortController();
    const first = { ...deps, signal: firstAbort.signal, onToolSettle: () => firstAbort.abort() };
    process.exitCode = 0;
    await runPlanExecuteCommand(args, first, controller);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    expect((await store.load(plan.id)).steps[0]!.status).toBe("running");
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("A");

    const secondAbort = new AbortController();
    await runPlanExecuteCommand(args, { ...deps, signal: secondAbort.signal }, controller);
    const completed = await store.load(plan.id);
    expect(completed.status).toBe("completed");
    expect(completed.steps.every((step) => step.status === "done")).toBe(true);
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("A");
    expect(readFileSync(join(cwd, "b.txt"), "utf8")).toBe("B");
    const sessions = new SessionStore({ cwd });
    const sessionCount = sessions.list().length;
    await runPlanExecuteCommand(args, { ...deps, signal: new AbortController().signal }, controller);
    expect(sessions.list()).toHaveLength(sessionCount);
  });

  it("rejects unsafe command shapes instead of guessing", async () => {
    const cwd = tempDir();
    const home = makeTempDir("auriga-plan-bad-home-");
    dirs.push(home);
    const env = isolatedEnv(home);
    expect((await runCli(["plan", "approve"], env, cwd)).code).toBe(2);
    expect((await runCli(["checkpoint", "restore", "cp-x"], env, cwd)).code).toBe(2);
    expect(existsSync(join(cwd, "a.ts"))).toBe(false);
  });
});
