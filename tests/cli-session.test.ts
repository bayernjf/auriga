import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cwdKey } from "../src/host/session/store.js";
import { isolatedEnv, makeTempDir, runCli } from "./helpers/run-cli.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = makeTempDir("auriga-cli-session-");
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sessionDir(home: string, ws: string): string {
  return join(home, ".auriga", "sessions", cwdKey(ws));
}

function sessionFiles(home: string, ws: string): string[] {
  const dir = sessionDir(home, ws);
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".jsonl")).sort() : [];
}

describe("session files of a CLI run", () => {
  it("lands a run in the session directory by default", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(["-p", "--mock", "-C", ws, "say hi"], isolatedEnv(home), ws);

    expect(res.code).toBe(0);
    const files = sessionFiles(home, ws);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f-]{36}\.jsonl$/i);

    const first = readFileSync(join(sessionDir(home, ws), files[0]!), "utf8").trim().split("\n")[0]!;
    expect(JSON.parse(first)).toMatchObject({ type: "goal", message: { content: "say hi" } });
  }, 60_000);

  it("creates the session under --session-id", async () => {
    const home = tempDir();
    const ws = tempDir();
    const id = randomUUID();
    const res = await runCli(["-p", "--mock", "-C", ws, "--session-id", id, "say hi"], isolatedEnv(home), ws);

    expect(res.code).toBe(0);
    expect(sessionFiles(home, ws)).toEqual([`${id}.jsonl`]);
  }, 60_000);

  it("exits 2 when --session-id is already taken", async () => {
    const home = tempDir();
    const ws = tempDir();
    const id = randomUUID();
    const env = isolatedEnv(home);
    const first = await runCli(["-p", "--mock", "-C", ws, "--session-id", id, "say hi"], env, ws);
    expect(first.code).toBe(0);

    const second = await runCli(["-p", "--mock", "-C", ws, "--session-id", id, "say hi"], env, ws);
    expect(second.code).toBe(2);
    expect(second.stderr).toContain(`session already exists: ${id}`);
  }, 60_000);

  it("exits 2 when --session-id is not a UUID", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(
      ["-p", "--mock", "-C", ws, "--session-id", "../../escape", "say hi"],
      isolatedEnv(home),
      ws,
    );

    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--session-id must be a UUID");
    expect(sessionFiles(home, ws)).toEqual([]);
  }, 60_000);

  it("exits 2 when --session-id is combined with --log-file", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(
      ["-p", "--mock", "-C", ws, "--session-id", randomUUID(), "--log-file", join(ws, "run.jsonl"), "say hi"],
      isolatedEnv(home),
      ws,
    );

    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--session-id cannot be combined with --log-file");
  }, 60_000);

  it("exits 2 when --session-id is combined with --resume", async () => {
    const home = tempDir();
    const ws = tempDir();
    const res = await runCli(
      ["-p", "--mock", "-C", ws, "--session-id", randomUUID(), "--resume", "say hi"],
      isolatedEnv(home),
      ws,
    );

    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--session-id cannot be combined with --resume");
  }, 60_000);

  it("keeps --log-file runs out of the session directory", async () => {
    const home = tempDir();
    const ws = tempDir();
    const logFile = join(ws, "run.jsonl");
    const res = await runCli(["-p", "--mock", "-C", ws, "--log-file", logFile, "say hi"], isolatedEnv(home), ws);

    expect(res.code).toBe(0);
    expect(existsSync(logFile)).toBe(true);
    expect(sessionFiles(home, ws)).toEqual([]);
  }, 60_000);
});
