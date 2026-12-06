import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentLoop, type LoopDeps } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { editFileTool } from "../src/tools/builtin/edit-file.js";
import { MockAdapter } from "../src/model/mock.js";
import { InMemoryEventLog } from "../src/log/event-log.js";

function makeDeps(verifyCommand: string, log: InMemoryEventLog, cwd: string): LoopDeps {
  const registry = new MapToolRegistry();
  registry.register(writeFileTool);
  return {
    assembler: new FullReplayAssembler(),
    model: new MockAdapter([
      { role: "assistant", content: "writing", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "x.txt", content: "hi\n" } }] },
      { role: "assistant", content: "done" },
    ]),
    registry,
    executor: new DefaultToolExecutor(registry, 8000),
    config: { cwd, maxTurns: 50, maxOutputTokens: 8000 },
    verifyCommand,
    log,
  };
}

describe("verify-on-edit", () => {
  it("runs the verify command after a successful write_file and records the outcome", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "auriga-verify-"));
    const log = new InMemoryEventLog();
    try {
      const t = await runAgentLoop("write x.txt", makeDeps("echo verified", log, cwd));
      expect(t.reason).toBe("completed");
      const verify = log.events.filter((e) => e.type === "verify");
      expect(verify).toHaveLength(1);
      expect(verify[0]).toMatchObject({ command: "echo verified", exitCode: 0 });
      expect(verify[0]!.stdout).toContain("verified");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("feeds a failing verify outcome back into the replayed messages", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "auriga-verify-"));
    const log = new InMemoryEventLog();
    try {
      await runAgentLoop("write x.txt", makeDeps("exit 3", log, cwd));
      const messages = log.replayMessages();
      const verifyMsg = messages.find((m) => m.role === "system" && m.content.includes("[verify]"));
      expect(verifyMsg).toBeDefined();
      expect(verifyMsg!.content).toContain("failed (exit 3)");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("runs the verify command after a successful edit_file", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "auriga-verify-"));
    const log = new InMemoryEventLog();
    const registry = new MapToolRegistry();
    registry.register(writeFileTool);
    registry.register(editFileTool);
    try {
      writeFileSync(join(cwd, "x.txt"), "one\ntwo\n");
      await runAgentLoop("edit x.txt", {
        assembler: new FullReplayAssembler(),
        model: new MockAdapter([
          {
            role: "assistant",
            content: "editing",
            toolCalls: [
              { id: "1", name: "edit_file", arguments: { path: "x.txt", old_string: "two", new_string: "three" } },
            ],
          },
          { role: "assistant", content: "done" },
        ]),
        registry,
        executor: new DefaultToolExecutor(registry, 8000),
        config: { cwd, maxTurns: 50, maxOutputTokens: 8000 },
        verifyCommand: "echo verified",
        log,
      });
      expect(log.events.filter((e) => e.type === "verify")).toHaveLength(1);
      expect(readFileSync(join(cwd, "x.txt"), "utf8")).toBe("one\nthree\n");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("does not run verify when no command is configured", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "auriga-verify-"));
    const log = new InMemoryEventLog();
    const registry = new MapToolRegistry();
    registry.register(writeFileTool);
    try {
      await runAgentLoop("write x.txt", {
        assembler: new FullReplayAssembler(),
        model: new MockAdapter([
          { role: "assistant", content: "writing", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "x.txt", content: "hi\n" } }] },
          { role: "assistant", content: "done" },
        ]),
        registry,
        executor: new DefaultToolExecutor(registry, 8000),
        config: { cwd, maxTurns: 50, maxOutputTokens: 8000 },
        log,
      });
      expect(log.events.filter((e) => e.type === "verify")).toHaveLength(0);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
