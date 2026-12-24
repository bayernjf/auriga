import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cwdKey } from "../src/host/session/store.js";
import { parseArgs } from "../src/cli/args.js";
import { isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-cli-resume-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sessionPath(home: string, ws: string, id: string): string {
  return join(home, ".auriga", "sessions", cwdKey(ws), `${id}.jsonl`);
}

/** Goals recorded in a session file, in order. */
function goalsIn(path: string): string[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type?: string; message?: { content?: string } })
    .filter((event) => event.type === "goal")
    .map((event) => event.message?.content ?? "");
}

describe("parseArgs session flags", () => {
  it("takes a UUID after --resume as the session id", () => {
    const id = randomUUID();
    const args = parseArgs(["-p", "--resume", id, "next goal"]);
    expect(args.resumeId).toBe(id);
    expect(args.resume).toBeUndefined();
    expect(args.goal).toBe("next goal");
  });

  it("keeps the valueless --resume when the next token is not a UUID", () => {
    const args = parseArgs(["--resume", "finish the job"]);
    expect(args.resume).toBe(true);
    expect(args.resumeId).toBeUndefined();
    expect(args.goal).toBe("finish the job");
  });

  it("parses --continue", () => {
    expect(parseArgs(["--continue", "go on"]).continueLast).toBe(true);
    expect(parseArgs(["go on"]).continueLast).toBeUndefined();
  });
});

describe("--resume <uuid>", () => {
  it("continues the session with a new goal", async () => {
    const home = tempDir();
    const ws = tempDir();
    const id = randomUUID();
    const env = isolatedEnv(home);
    const first = await runCli(["-p", "--mock", "-C", ws, "--session-id", id, "first goal"], env, ws);
    expect(first.code).toBe(0);

    const second = await runCli(["-p", "--mock", "-C", ws, "--json", "--resume", id, "second goal"], env, ws);
    expect(second.code).toBe(0);
    expect(goalsIn(sessionPath(home, ws, id))).toEqual(["first goal", "second goal"]);
    expect((JSON.parse(second.stdout.trim()) as { sessionId: string }).sessionId).toBe(id);
  }, 60_000);

  it("exits 2 when the session is unknown", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--resume", randomUUID(), "go on"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("session not found");
  }, 60_000);

  it("gives a resumed session its own --max-turns budget on top of the turns it already used", async () => {
    const home = tempDir();
    const ws = tempDir();
    const id = randomUUID();
    const path = sessionPath(home, ws, id);
    mkdirSync(join(path, ".."), { recursive: true });
    const seeded = [
      JSON.stringify({ type: "goal", message: { role: "user", content: "old goal" } }),
      ...Array.from({ length: 50 }, () =>
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: "old" } }),
      ),
    ];
    writeFileSync(path, `${seeded.join("\n")}\n`, "utf8");

    const res = await runCli(
      ["-p", "--mock", "-C", ws, "--json", "--max-turns", "4", "--resume", id, "continue"],
      isolatedEnv(home),
      ws,
    );
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout.trim()) as { reason: string; turns: number };
    // 50 from the log plus the 4 turns this run was allowed; without the
    // compensation the first turn would already hit max_turns.
    expect(parsed.reason).toBe("completed");
    expect(parsed.turns).toBe(54);
  }, 60_000);

  it("exits 2 without a goal", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--resume", randomUUID()], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("need a goal");
  }, 60_000);

  it("exits 2 when combined with --log-file", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(
      ["-p", "--mock", "-C", ws, "--resume", randomUUID(), "--log-file", join(ws, "run.jsonl"), "go on"],
      isolatedEnv(home),
      ws,
    );
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--resume <uuid> cannot be combined with --log-file");
  }, 60_000);

  it("exits 2 for a valueless --resume without --log-file", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--resume", "go on"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--resume requires --log-file");
  }, 60_000);
});

describe("--continue", () => {
  it("continues the most recent session of this directory", async () => {
    const home = tempDir();
    const ws = tempDir();
    const env = isolatedEnv(home);
    const older = randomUUID();
    const newer = randomUUID();
    expect((await runCli(["-p", "--mock", "-C", ws, "--session-id", older, "first goal"], env, ws)).code).toBe(0);
    expect((await runCli(["-p", "--mock", "-C", ws, "--session-id", newer, "second goal"], env, ws)).code).toBe(0);

    const res = await runCli(["-p", "--mock", "-C", ws, "--continue", "third goal"], env, ws);
    expect(res.code).toBe(0);
    expect(goalsIn(sessionPath(home, ws, newer))).toEqual(["second goal", "third goal"]);
    expect(goalsIn(sessionPath(home, ws, older))).toEqual(["first goal"]);
  }, 60_000);

  it("exits 2 when there is no session to continue", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--continue", "go on"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("no session to continue");
  }, 60_000);

  it("exits 2 without a goal", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--continue"], isolatedEnv(home), ws);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("need a goal");
  }, 60_000);

  it("exits 2 when combined with --log-file or --resume", async () => {
    const home = tempDir();
    const ws = tempDir();
    const env = isolatedEnv(home);
    const withLog = await runCli(
      ["-p", "--mock", "-C", ws, "--continue", "--log-file", join(ws, "run.jsonl"), "go on"],
      env,
      ws,
    );
    expect(withLog.code).toBe(2);
    expect(withLog.stderr).toContain("--continue cannot be combined with --log-file");

    const withResume = await runCli(["-p", "--mock", "-C", ws, "--continue", "--resume", "go on"], env, ws);
    expect(withResume.code).toBe(2);
    expect(withResume.stderr).toContain("--continue cannot be combined with --resume");
  }, 60_000);
});

describe("--json result object", () => {
  it("reports the session id and usage", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "--json", "say hi"], isolatedEnv(home), ws);
    expect(res.code).toBe(0);

    const parsed = JSON.parse(res.stdout.trim()) as {
      sessionId: string;
      usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    };
    expect(parsed.sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(existsSync(sessionPath(home, ws, parsed.sessionId))).toBe(true);
    expect(Object.keys(parsed.usage).sort()).toEqual(["completionTokens", "promptTokens", "totalTokens"]);
    for (const value of Object.values(parsed.usage)) expect(typeof value).toBe("number");
  }, 60_000);
});
