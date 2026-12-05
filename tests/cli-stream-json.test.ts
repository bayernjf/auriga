import { describe, expect, it, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliEntry, isolatedEnv, runCli } from "./helpers/run-cli.js";

const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-stream-json-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface StreamResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Like runCli, but with stdin the test writes to and then closes. */
function runWithStdin(argv: string[], env: NodeJS.ProcessEnv, cwd: string, input: string): Promise<StreamResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliEntry, ...argv], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

const userLine = (content: string): string =>
  `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;

describe("--output-format stream-json", () => {
  it("writes session/update lines and ends with the turn outcome", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const result = await runCli(
      ["--mock", "--output-format", "stream-json", "goal"],
      isolatedEnv(makeDir()),
      dir,
    );

    expect(result.code).toBe(0);
    const lines = result.stdout.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.length).toBeGreaterThan(1);
    // Every line but the last is a session/update parameter.
    for (const line of lines.slice(0, -1)) {
      expect(line).toHaveProperty("sessionId");
      expect(line.update).toHaveProperty("sessionUpdate");
    }
    const last = lines.at(-1) ?? {};
    expect(last).toMatchObject({ stopReason: "end_turn" });
    expect(last.usage).toMatchObject({ totalTokens: expect.any(Number) });
    expect(last).not.toHaveProperty("update");
  });
});

describe("--input-format stream-json", () => {
  it("runs one turn per stdin line and exits on the last result", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const result = await runWithStdin(
      ["--mock", "--output-format", "stream-json", "--input-format", "stream-json"],
      isolatedEnv(makeDir()),
      dir,
      `${userLine("first")}${userLine("second")}`,
    );

    expect(result.code).toBe(0);
    const lines = result.stdout.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    const outcomes = lines.filter((line) => !("update" in line));
    expect(outcomes).toHaveLength(2);
    // One session for the whole stream.
    const sessionIds = new Set(lines.map((line) => String(line.sessionId)));
    expect(sessionIds.size).toBe(1);
  });

  it("exits 0 when stdin carries no turn", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const result = await runWithStdin(
      ["--mock", "--input-format", "stream-json"],
      isolatedEnv(makeDir()),
      dir,
      "",
    );
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("");
  });

  it("exits 2 on a line that is not a user message", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const result = await runWithStdin(
      ["--mock", "--input-format", "stream-json"],
      isolatedEnv(makeDir()),
      dir,
      `${JSON.stringify({ type: "assistant", message: { role: "assistant", content: "no" } })}\n`,
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--input-format stream-json: expected");
  });

  it("refuses a goal on the command line and a resume flag", { timeout: 60000 }, async () => {
    const dir = makeDir();
    const withGoal = await runCli(
      ["--mock", "--input-format", "stream-json", "goal"],
      isolatedEnv(makeDir()),
      dir,
    );
    expect(withGoal.code).toBe(2);
    expect(withGoal.stderr).toContain("takes its goals from stdin");

    const withResume = await runCli(
      ["--mock", "--input-format", "stream-json", "--continue"],
      isolatedEnv(makeDir()),
      dir,
    );
    expect(withResume.code).toBe(2);
    expect(withResume.stderr).toContain("cannot be combined with --resume or --continue");
  });
});
