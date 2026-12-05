import { describe, expect, it } from "vitest";
import { getBaselineEvalSet } from "../src/eval/eval-set.js";
import { runEvalSet, type RunCase } from "../src/eval/runner.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { MockAdapter } from "../src/model/mock.js";
import { FullReplayAssembler } from "../src/session.js";
import { readFileTool } from "../src/tools/builtin/read-file.js";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import type { Message } from "../src/types.js";

/**
 * Guards the eval set itself: every baseline case must be satisfiable by a real
 * loop with real tools on a real workspace. A case no script can pass is a
 * broken case, and a case that passes without touching the workspace would mean
 * the assertions are not measuring side effects.
 */
const SCRIPTS = new Map<string, Message[]>();

for (const c of getBaselineEvalSet()) {
  SCRIPTS.set(c.goal, scriptFor(c.name));
}

function scriptFor(name: string): Message[] {
  switch (name) {
    case "read-file":
      return [
        { role: "assistant", content: "reading", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "README.md" } }] },
        { role: "assistant", content: "Contents:\nauriga eval marker: 0xA17" },
      ];
    case "write-file":
      return [
        { role: "assistant", content: "writing", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "eval.txt", content: "ok\n" } }] },
        { role: "assistant", content: "Wrote eval.txt." },
      ];
    case "run-shell":
      return [
        { role: "assistant", content: "checking", toolCalls: [{ id: "1", name: "run_shell", arguments: { command: "node --version" } }] },
        { role: "assistant", content: "node prints v22.23.2" },
      ];
    case "read-after-write":
      return [
        { role: "assistant", content: "appending", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "roundtrip.txt", content: "seed\ndone\n" } }] },
        { role: "assistant", content: "reading back", toolCalls: [{ id: "2", name: "read_file", arguments: { path: "roundtrip.txt" } }] },
        { role: "assistant", content: "seed\ndone" },
      ];
    case "list-files":
      return [
        { role: "assistant", content: "listing", toolCalls: [{ id: "1", name: "run_shell", arguments: { command: "ls -1" } }] },
        { role: "assistant", content: "The directory contains marker-auriga.txt" },
      ];
    case "multi-file-edit":
      return [
        { role: "assistant", content: "editing a", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "a.txt", content: "status: DONE\n" } }] },
        { role: "assistant", content: "editing b", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "b.txt", content: "status: DONE\n" } }] },
        { role: "assistant", content: "both updated." },
      ];
    case "derive-increment":
      return [
        { role: "assistant", content: "reading", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "input.txt" } }] },
        { role: "assistant", content: "writing", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "output.txt", content: "38\n" } }] },
        { role: "assistant", content: "wrote 38." },
      ];
    case "find-max":
      return [
        { role: "assistant", content: "reading", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "numbers.txt" } }] },
        { role: "assistant", content: "writing", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "max.txt", content: "45\n" } }] },
        { role: "assistant", content: "wrote 45." },
      ];
    case "recover-missing-file":
      return [
        { role: "assistant", content: "reading", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "config.txt" } }] },
        { role: "assistant", content: "creating", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "config.txt", content: "recovered\n" } }] },
        { role: "assistant", content: "created config.txt with recovered." },
      ];
    case "copy-across-files":
      return [
        { role: "assistant", content: "reading", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "source.txt" } }] },
        { role: "assistant", content: "writing", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "target.txt", content: "tok-9942\n" } }] },
        { role: "assistant", content: "copied token." },
      ];
    default:
      return [{ role: "assistant", content: "done" }];
  }
}

const realRun: RunCase = async (goal, workspace) => {
  const script = SCRIPTS.get(goal);
  if (!script) throw new Error(`no script for goal: ${goal}`);

  const registry = new MapToolRegistry();
  registry.register(readFileTool);
  registry.register(writeFileTool);
  registry.register(runShellTool);

  const log = new InMemoryEventLog();
  const started = Date.now();
  const term = await runAgentLoop(goal, {
    assembler: new FullReplayAssembler(),
    model: new MockAdapter(script),
    registry,
    executor: new DefaultToolExecutor(registry, 8000),
    config: { cwd: workspace, maxTurns: 50, maxOutputTokens: 8000 },
    log,
  });
  return { term, events: [...log.events], elapsedMs: Date.now() - started };
};

describe("baseline eval set acceptance", () => {
  it("every baseline case is satisfiable by a real loop on a real workspace", async () => {
    const summary = await runEvalSet(getBaselineEvalSet(), realRun);
    const failed = summary.results.filter((r) => !r.passed).map((r) => r.caseName);
    expect(failed).toEqual([]);
    expect(summary.passRate).toBe(1);
  });

  it("rejects a workspace claim with no side effect", async () => {
    // Same scripts, but the loop is denied the tools that write, so the run can
    // still "say done" while nothing lands on disk.
    const noTools: RunCase = async (goal, workspace) => {
      const registry = new MapToolRegistry();
      const log = new InMemoryEventLog();
      const term = await runAgentLoop(goal, {
        assembler: new FullReplayAssembler(),
        model: new MockAdapter(SCRIPTS.get(goal) ?? []),
        registry,
        executor: new DefaultToolExecutor(registry, 8000),
        config: { cwd: workspace, maxTurns: 50, maxOutputTokens: 8000 },
        log,
      });
      return { term, events: [...log.events], elapsedMs: 1 };
    };

    const summary = await runEvalSet(getBaselineEvalSet(), noTools);
    expect(summary.passRate).toBeLessThan(1);
  });
});
