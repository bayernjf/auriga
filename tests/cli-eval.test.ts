import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalChildArgv, evalExitCode, formatEvalReport, readChildRun } from "../src/cli/eval.js";
import { parseArgs } from "../src/cli/args.js";
import type { EvalSummary } from "../src/eval/runner.js";

const base = { cliEntry: "/repo/dist/cli.js", logDir: "/logs", maxTurns: 40, dangerLevel: 3 };

describe("evalChildArgv", () => {
  it("passes the workspace, caps and log file to the child CLI", () => {
    const argv = evalChildArgv(base, "fix the bug", "/ws/case-1", "/logs/case-1.jsonl");
    expect(argv).toEqual([
      "/repo/dist/cli.js",
      "-p",
      "-C",
      "/ws/case-1",
      "--danger-level",
      "3",
      "--max-turns",
      "40",
      "--log-file",
      "/logs/case-1.jsonl",
      "fix the bug",
    ]);
  });

  it("adds optional context and model flags only when configured", () => {
    const argv = evalChildArgv(
      { ...base, compress: 24, maxOutputTokens: 4000, modelConfig: "/tmp/model.json" },
      "go",
      "/ws",
      "/logs/x.jsonl",
    );
    expect(argv).toContain("--compress");
    expect(argv[argv.indexOf("--compress") + 1]).toBe("24");
    expect(argv).toContain("--max-output-tokens");
    expect(argv[argv.indexOf("--model-config") + 1]).toBe("/tmp/model.json");
    expect(argv[argv.length - 1]).toBe("go");
  });
});

describe("readChildRun", () => {
  function logWith(lines: unknown[]): string {
    const dir = mkdtempSync(join(tmpdir(), "auriga-eval-cli-"));
    const file = join(dir, "run.jsonl");
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
    return file;
  }

  it("recovers termination and summed usage from the event log", () => {
    const file = logWith([
      { type: "goal", message: { role: "user", content: "go" } },
      { type: "usage", usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
      { type: "usage", usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 } },
      { type: "termination", term: { reason: "completed", turns: 4, lastOutput: "done" } },
    ]);
    const run = readChildRun(file, 1234, 0, "");
    expect(run.term).toEqual({ reason: "completed", turns: 4, lastOutput: "done" });
    expect(run.usage).toEqual({ promptTokens: 15, completionTokens: 3, totalTokens: 18 });
    expect(run.elapsedMs).toBe(1234);
  });

  it("reports an error termination when the log has none", () => {
    const run = readChildRun(logWith([{ type: "goal", message: { role: "user", content: "go" } }]), 10, 1, "");
    expect(run.term.reason).toBe("error");
    expect(run.term.lastOutput).toContain("no termination event");
    expect(run.usage).toBeUndefined();
  });

  it("never throws on an unreadable log", () => {
    const run = readChildRun(join(tmpdir(), "definitely-missing-auriga-log.jsonl"), 5, 137, "boom");
    expect(run.term.reason).toBe("error");
    expect(run.term.lastOutput).toContain("exit 137");
    expect(run.events).toEqual([]);
  });
});

const summary = (passed: boolean[]): EvalSummary => ({
  passRate: passed.filter(Boolean).length / passed.length,
  totalTurns: 10,
  totalElapsedMs: 1000,
  results: passed.map((p, i) => ({ caseName: `c${i}`, passed: p, turns: 5, elapsedMs: 500, attempts: 1, timedOut: false })),
});

describe("report and exit code", () => {
  it("prints a stable JSON report including token totals when known", () => {
    const withUsage: EvalSummary = { ...summary([true, false]), totalUsage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } };
    const parsed = JSON.parse(formatEvalReport("evals/x.json", withUsage)) as Record<string, unknown>;
    expect(parsed.set).toBe("evals/x.json");
    expect(parsed.passRate).toBe(0.5);
    expect(parsed.totalUsage).toEqual({ promptTokens: 1, completionTokens: 2, totalTokens: 3 });
    expect(Array.isArray(parsed.results)).toBe(true);
  });

  it("omits totalUsage when no case reported usage", () => {
    expect(JSON.parse(formatEvalReport("s.json", summary([true])))).not.toHaveProperty("totalUsage");
  });

  it("reports why each case ended", () => {
    const s: EvalSummary = {
      ...summary([false]),
      results: [
        {
          caseName: "c0",
          passed: false,
          turns: 0,
          elapsedMs: 1,
          attempts: 1,
          timedOut: true,
          reason: "timeout",
        },
      ],
    };
    const parsed = JSON.parse(formatEvalReport("s.json", s)) as { results: Record<string, unknown>[] };
    expect(parsed.results[0]).toMatchObject({ caseName: "c0", reason: "timeout", timedOut: true, passed: false });
  });

  it("exits 0 only when every case passed", () => {
    expect(evalExitCode(summary([true, true]))).toBe(0);
    expect(evalExitCode(summary([true, false]))).toBe(1);
  });
});

describe("eval flags", () => {
  it("parses the eval command options", () => {
    const args = parseArgs([
      "--eval",
      "evals/auriga-hard.json",
      "--eval-repo",
      ".",
      "--eval-link",
      "node_modules, .cache",
      "--eval-timeout",
      "1800000",
      "--eval-retries",
      "2",
    ]);
    expect(args.eval).toBe("evals/auriga-hard.json");
    expect(args.evalRepo).toBe(".");
    expect(args.evalLinkDirs).toEqual(["node_modules", ".cache"]);
    expect(args.evalTimeout).toBe(1800000);
    expect(args.evalRetries).toBe(2);
  });

  it("accepts zero retries and rejects a non-numeric timeout", () => {
    expect(parseArgs(["--eval", "s.json", "--eval-retries", "0"]).evalRetries).toBe(0);
    expect(parseArgs(["--eval", "s.json", "--eval-timeout", "soon"]).evalTimeout).toBeUndefined();
  });
});
