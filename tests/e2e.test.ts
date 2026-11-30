import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentLoop } from "../src/loop/loop.js";
import { FullReplayAssembler } from "../src/session.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { readFileTool } from "../src/tools/builtin/read-file.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { runShellTool } from "../src/tools/builtin/run-shell.js";
import { MockAdapter } from "../src/model/mock.js";
import type { Message } from "../src/types.js";

const tmpDirs: string[] = [];
async function makeTmpDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "auriga-e2e-"));
  tmpDirs.push(d);
  return d;
}

afterEach(async () => {
  await Promise.all(tmpDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("M1 e2e acceptance", () => {
  it("read README -> write file -> run command -> complete, unattended", async () => {
    const cwd = await makeTmpDir();
    await writeFile(join(cwd, "README.md"), "# hello\n");

    const script: Message[] = [
      { role: "assistant", content: "read", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "README.md" } }] },
      { role: "assistant", content: "write", toolCalls: [{ id: "2", name: "write_file", arguments: { path: "out.txt", content: "done" } }] },
      { role: "assistant", content: "run", toolCalls: [{ id: "3", name: "run_shell", arguments: { command: "echo ok" } }] },
      { role: "assistant", content: "All done." },
    ];

    const registry = new MapToolRegistry();
    registry.register(readFileTool);
    registry.register(writeFileTool);
    registry.register(runShellTool);

    const term = await runAgentLoop("finish the demo", {
      assembler: new FullReplayAssembler(),
      model: new MockAdapter(script),
      registry,
      executor: new DefaultToolExecutor(registry, 8000),
      config: { cwd, maxTurns: 50, maxOutputTokens: 8000 },
    });

    expect(term.reason).toBe("completed");
    expect(term.turns).toBe(4);
    expect(await readFile(join(cwd, "out.txt"), "utf8")).toBe("done");
  });
});
