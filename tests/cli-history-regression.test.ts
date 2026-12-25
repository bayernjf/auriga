import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendHistoryEntry, historyEntryFromSummary } from "../src/eval/history.js";
import { loadRegressionManifest } from "../src/cli/regression.js";
import type { EvalSummary } from "../src/eval/runner.js";
import { isolatedEnv, repoRoot, runCli } from "./helpers/run-cli.js";

function sandbox(): { home: string; ws: string; cleanup: () => void } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "auriga-history-cli-")));
  const home = join(base, "home");
  const ws = join(base, "ws");
  mkdirSync(home, { recursive: true });
  mkdirSync(ws, { recursive: true });
  return { home, ws, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

function sampledSummary(passTurns: number[], passElapsed: number[]): EvalSummary {
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    passRate: 1,
    totalTurns: Math.round(mean(passTurns) * 10) / 10,
    totalElapsedMs: Math.round(mean(passElapsed)),
    results: [
      {
        caseName: "case",
        passed: true,
        turns: mean(passTurns),
        elapsedMs: mean(passElapsed),
        attempts: passTurns.length,
        timedOut: false,
        passRate: 1,
        samples: passTurns.map((turns, i) => ({ passed: true, turns, elapsedMs: passElapsed[i]!, attempts: 1, timedOut: false })),
      },
    ],
  };
}

describe("auriga history CLI", () => {
  it("says there is no history yet in an empty workspace", async () => {
    const box = sandbox();
    try {
      const res = await runCli(["history"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(0);
      expect(res.stdout.trim()).toBe("no eval history at .auriga/eval-history.jsonl");
    } finally {
      box.cleanup();
    }
  });

  it("prints the trend table and the JSON view of a recorded history", async () => {
    const box = sandbox();
    try {
      const path = join(box.ws, "hist.jsonl");
      const first = historyEntryFromSummary(sampledSummary([10, 10.2, 9.8], [1000, 1020, 980]), {
        set: "evals/x.json",
        auriga: "0.4.0",
        commit: "130795c",
        model: { kind: "openai", model: "agnes-3.0-flash" },
        at: "2026-12-25T10:00:00.000Z",
      });
      const second = historyEntryFromSummary(sampledSummary([10.1, 9.9, 10.05], [1010, 990, 1005]), {
        set: "evals/x.json",
        auriga: "0.4.0",
        commit: "130795c",
        model: { kind: "openai", model: "agnes-3.0-flash" },
        at: "2026-12-25T11:00:00.000Z",
      });
      appendHistoryEntry(path, first);
      appendHistoryEntry(path, second);

      const text = await runCli(["history", "hist.jsonl"], isolatedEnv(box.home), box.ws);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain("set: evals/x.json");
      expect(text.stdout).toContain("agnes-3.0-flash");
      expect(text.stdout).toContain("(first)");
      expect(text.stdout).toContain("equal (noise ±");

      const json = await runCli(["history", "--json", "hist.jsonl"], isolatedEnv(box.home), box.ws);
      expect(json.code).toBe(0);
      const parsed = JSON.parse(json.stdout) as { path: string; sets: { set: string; rows: { judgement?: { verdict: string } }[] }[] };
      expect(parsed.path).toBe("hist.jsonl");
      expect(parsed.sets[0]!.set).toBe("evals/x.json");
      expect(parsed.sets[0]!.rows[0]!.judgement).toBeUndefined();
      expect(parsed.sets[0]!.rows[1]!.judgement?.verdict).toBe("equal");
    } finally {
      box.cleanup();
    }
  });

  it("fails with exit 2 on a corrupt history file and on a bad request", async () => {
    const box = sandbox();
    try {
      const path = join(box.ws, "bad.jsonl");
      writeFileSync(path, `{oops}\n`);
      const res = await runCli(["history", "bad.jsonl"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("history: corrupt eval history");
      expect(res.stderr).toContain("bad.jsonl:1");

      const usage = await runCli(["history", "a", "b"], isolatedEnv(box.home), box.ws);
      expect(usage.code).toBe(2);
      expect(usage.stderr).toContain("Usage: auriga history");
    } finally {
      box.cleanup();
    }
  });
});

describe("regression manifest and CLI guards", () => {
  it("ships a fixed regression manifest whose suites exist in the repo", () => {
    const manifest = loadRegressionManifest(join(repoRoot, "evals", "regression.json"));
    expect(manifest.version).toBe(1);
    expect(manifest.suites.map((s) => s.name)).toEqual(["auriga-hard", "real"]);
    for (const suite of manifest.suites) {
      expect(existsSync(join(repoRoot, suite.set)), suite.set).toBe(true);
      expect(suite.repo).toBe(".");
    }
  });

  it("rejects a malformed manifest with the offending field", () => {
    const dir = mkdtempSync(join(tmpdir(), "auriga-manifest-"));
    try {
      const write = (name: string, body: unknown): string => {
        const p = join(dir, name);
        writeFileSync(p, JSON.stringify(body));
        return p;
      };
      expect(() => loadRegressionManifest(join(dir, "missing.json"))).toThrow("regression manifest not found");
      expect(() => loadRegressionManifest(write("v2.json", { version: 2, suites: [] }))).toThrow("version must be 1");
      expect(() => loadRegressionManifest(write("empty.json", { version: 1, suites: [] }))).toThrow("non-empty array");
      expect(() =>
        loadRegressionManifest(
          write("dup.json", {
            version: 1,
            suites: [
              { name: "a", set: "evals/a.json" },
              { name: "a", set: "evals/b.json" },
            ],
          }),
        ),
      ).toThrow('duplicate suite name "a"');
      expect(() => loadRegressionManifest(write("runs.json", { version: 1, suites: [{ name: "a", set: "x", runs: 0 }] }))).toThrow(
        "runs must be a positive integer",
      );
      expect(() => loadRegressionManifest(write("name.json", { version: 1, suites: [{ name: "Bad Name", set: "x" }] }))).toThrow(
        "name must match",
      );
      expect(() => loadRegressionManifest(write("set.json", { version: 1, suites: [{ name: "a", set: "" }] }))).toThrow(
        "set must be a non-empty path",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to run the regression set on the scripted demo model", async () => {
    const box = sandbox();
    try {
      const res = await runCli(["regression"], isolatedEnv(box.home), box.ws);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("auriga regression requires a real model");
    } finally {
      box.cleanup();
    }
  });

  it("validates the manifest before spending on the model", async () => {
    const box = sandbox();
    try {
      const env = isolatedEnv(box.home, {
        MODEL_HUB_BASE_URL: "http://127.0.0.1:9/v1",
        MODEL_HUB_API_KEY: "dummy",
        MODEL_NAME: "dummy",
      });
      const res = await runCli(["regression", "nope.json"], env, box.ws);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("[regression] regression manifest not found: nope.json");
      const usage = await runCli(["regression", "a", "b"], env, box.ws);
      expect(usage.code).toBe(2);
      expect(usage.stderr).toContain("Usage: auriga regression");
    } finally {
      box.cleanup();
    }
  });
});