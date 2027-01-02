import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  buildEvalRun,
  compareEvalRuns,
  evalChildArgv,
  evalChildEnv,
  evalExitCode,
  evalBackendChoice,
  evalBackendRefusal,
  evalSandboxFallbackNotice,
  evalRunSettings,
  finishEvalRun,
  formatEvalComparison,
  formatEvalReport,
  loadEvalReport,
  parseEvalReport,
  readChildRun,
  resolveEvalCaseTimeout,
  writeEvalReport,
} from "../src/cli/eval.js";
import { parseArgs } from "../src/cli/args.js";
import { aggregateSamples, type EvalSample, type EvalSummary } from "../src/eval/runner.js";

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "auriga-eval-report-"));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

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
      "--no-repo-map",
      "--no-lsp",
      "--",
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

  it("forwards --tool-timeout only when configured", () => {
    expect(evalChildArgv(base, "go", "/ws", "/logs/x.jsonl")).not.toContain("--tool-timeout");
    const argv = evalChildArgv({ ...base, toolTimeoutMs: 0 }, "go", "/ws", "/logs/x.jsonl");
    expect(argv[argv.indexOf("--tool-timeout") + 1]).toBe("0");
  });

  it("forwards repo map flags and records them in settings", () => {
    const run = { ...base, repoMap: { maxTokens: 900, maxSymbols: 40 } };
    const argv = evalChildArgv(run, "go", "/ws", "/logs/x.jsonl");
    expect(argv).toContain("--repo-map");
    expect(argv).not.toContain("--no-repo-map");
    expect(argv[argv.indexOf("--repo-map-tokens") + 1]).toBe("900");
    expect(argv[argv.indexOf("--repo-map-symbols") + 1]).toBe("40");
    expect(evalRunSettings(run, {}).repoMap).toEqual({ maxTokens: 900, maxSymbols: 40 });
  });

  it("disables the default repo map in eval children unless enabled explicitly", () => {
    const argv = evalChildArgv(base, "go", "/ws", "/logs/x.jsonl");
    expect(argv).toContain("--no-repo-map");
    expect(argv).not.toContain("--repo-map");
  });

  it("forwards plan mode without changing the default argv", () => {
    expect(evalChildArgv(base, "go", "/ws", "/logs/x.jsonl")).not.toContain("--plan");
    expect(evalChildArgv({ ...base, planMode: true }, "go", "/ws", "/logs/x.jsonl")).toContain("--plan");
    expect(evalRunSettings({ ...base, planMode: true }, {}).planMode).toBe(true);
  });

  it("forwards sandbox loopback opt-in and records it in settings", () => {
    const run = { ...base, backend: "sandbox" as const, sandboxLoopback: true };
    const argv = evalChildArgv(run, "go", "/ws", "/logs/x.jsonl");
    expect(argv[argv.indexOf("--backend") + 1]).toBe("sandbox");
    expect(argv).toContain("--sandbox-loopback");
    expect(evalRunSettings(run, {}).sandboxLoopback).toBe(true);
    expect(evalRunSettings(base, {}).sandboxLoopback).toBeUndefined();
  });

  it("forwards the pre-request budget flags when configured", () => {
    const argv = evalChildArgv(
      { ...base, contextWindow: 128000, noBudget: true },
      "go",
      "/ws",
      "/logs/x.jsonl",
    );
    expect(argv[argv.indexOf("--context-window") + 1]).toBe("128000");
    expect(argv).toContain("--no-budget");
  });

  it("omits budget flags by default", () => {
    const argv = evalChildArgv(base, "go", "/ws", "/logs/x.jsonl");
    expect(argv).not.toContain("--context-window");
    expect(argv).not.toContain("--no-budget");
  });

  it("separates the goal so a goal starting with a dash stays a goal", () => {
    const argv = evalChildArgv(base, "--fix the bug", "/ws", "/logs/x.jsonl");
    expect(argv[argv.length - 2]).toBe("--");
    expect(argv[argv.length - 1]).toBe("--fix the bug");
  });

  it("appends extra flags before the separator, so they never read as a goal", () => {
    const argv = evalChildArgv(
      { ...base, extraArgv: ["--prompt-file", "/tmp/variant.json"] },
      "go",
      "/ws",
      "/logs/x.jsonl",
    );
    expect(argv.slice(-4)).toEqual(["--prompt-file", "/tmp/variant.json", "--", "go"]);
  });
});

describe("buildEvalRun", () => {
  it("kills the eval child and its descendants on abort", async () => {
    const dir = tempDir();
    const marker = join(dir, "eval-orphan.txt");
    const script = join(dir, "child.cjs");
    writeFileSync(
      script,
      `const { spawn } = require("node:child_process");\n` +
        `const marker = ${JSON.stringify(marker)};\n` +
        `spawn(process.execPath, ["-e", "setTimeout(() => require('fs').writeFileSync(process.argv[1], 'orphan'), 900)", marker], { stdio: "ignore" });\n` +
        `setTimeout(() => {}, 5000);\n`,
      "utf8",
    );
    const controller = new AbortController();
    const run = buildEvalRun({ ...base, cliEntry: script, logDir: join(dir, "logs") });
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    const pending = run("go", workspace, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  it("runs the child in the workspace and scrubs host repository paths from its environment", async () => {
    const dir = tempDir();
    const workspace = join(dir, "workspace");
    mkdirSync(workspace, { recursive: true });
    const out = join(dir, "child-env.json");
    const script = join(dir, "env-child.cjs");
    writeFileSync(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify({` +
        `cwd: process.cwd(), pwd: process.env.PWD, oldpwd: process.env.OLDPWD ?? null, initCwd: process.env.INIT_CWD ?? null, ` +
        `npmPackage: process.env.npm_package_json ?? null, path: process.env.PATH ?? "" }));\n`,
      "utf8",
    );
    const hostRoot = process.cwd();
    const saved = {
      INIT_CWD: process.env.INIT_CWD,
      OLDPWD: process.env.OLDPWD,
      npm_package_json: process.env.npm_package_json,
      PATH: process.env.PATH,
    };
    try {
      process.env.INIT_CWD = hostRoot;
      process.env.OLDPWD = hostRoot;
      process.env.npm_package_json = join(hostRoot, "package.json");
      process.env.PATH = `${join(hostRoot, "node_modules", ".bin")}${delimiter}${saved.PATH ?? ""}`;
      const run = buildEvalRun({ ...base, cliEntry: script, logDir: join(dir, "logs") });
      await run("go", workspace);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    const seen = JSON.parse(readFileSync(out, "utf8")) as {
      cwd: string;
      pwd: string;
      oldpwd: string | null;
      initCwd: string | null;
      npmPackage: string | null;
      path: string;
    };
    expect(seen.cwd).toBe(realpathSync(workspace));
    expect(seen.pwd).toBe(workspace);
    expect(seen.oldpwd).toBeNull();
    expect(seen.initCwd).toBeNull();
    expect(seen.npmPackage).toBeNull();
    expect(seen.path.split(delimiter)).not.toContain(join(hostRoot, "node_modules", ".bin"));
  }, 30_000);

  it("builds a scrubbed eval child environment from an explicit base env", () => {
    const env = evalChildEnv("/tmp/auriga-ws", "/repo", {
      PWD: "/repo",
      OLDPWD: "/repo",
      INIT_CWD: "/repo",
      npm_package_json: "/repo/package.json",
      PATH: "/repo/node_modules/.bin:/usr/bin",
      KEEP: "/elsewhere",
    });
    expect(env).toEqual({
      PWD: "/tmp/auriga-ws",
      PATH: "/usr/bin",
      KEEP: "/elsewhere",
      AURIGA_USAGE_FEATURE: "eval",
    });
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
  it("uses a finite default case timeout and preserves explicit overrides", () => {
    expect(resolveEvalCaseTimeout(undefined)).toBe(600_000);
    expect(resolveEvalCaseTimeout(1_800_000)).toBe(1_800_000);
  });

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

  it("parses where to save the report and which baseline to judge against", () => {
    const args = parseArgs(["--eval", "s.json", "--eval-out", "out.json", "--eval-compare", "old.json"]);
    expect(args.evalOut).toBe("out.json");
    expect(args.evalCompare).toBe("old.json");
    expect(parseArgs(["--eval", "s.json"])).not.toHaveProperty("evalOut");
    expect(parseArgs(["--eval", "s.json"])).not.toHaveProperty("evalCompare");
  });

  it("accepts a whole positive number of samples and nothing else", () => {
    expect(parseArgs(["--eval", "s.json", "--eval-runs", "5"]).evalRuns).toBe(5);
    for (const bad of ["0", "-1", "2.5", "many"]) {
      expect(parseArgs(["--eval", "s.json", "--eval-runs", bad])).not.toHaveProperty("evalRuns");
    }
  });
});

const usage = (totalTokens: number) => ({ promptTokens: totalTokens - 100, completionTokens: 100, totalTokens });

const saved: EvalSummary = {
  passRate: 0.5,
  totalTurns: 10,
  totalElapsedMs: 1000,
  totalUsage: { promptTokens: 1300, completionTokens: 200, totalTokens: 1500 },
  results: [
    { caseName: "c0", passed: true, turns: 6, elapsedMs: 600, attempts: 1, timedOut: false, reason: "completed", usage: usage(1000), lastOutput: "ok" },
    { caseName: "c1", passed: false, turns: 4, elapsedMs: 400, attempts: 2, timedOut: true, reason: "timeout" },
  ],
};

describe("saved reports", () => {
  it("round-trips through the report format", () => {
    expect(parseEvalReport(formatEvalReport("s.json", saved))).toEqual(saved);
  });

  it("round-trips a per-case maxTurns override and rejects malformed values", () => {
    const oversized: EvalSummary = {
      ...saved,
      results: [{ ...saved.results[0]!, maxTurns: 80 }, saved.results[1]!],
    };
    const text = formatEvalReport("s.json", oversized);
    expect((JSON.parse(text) as { results: Record<string, unknown>[] }).results[0]!.maxTurns).toBe(80);
    expect(parseEvalReport(text)).toEqual(oversized);
    const bad = JSON.stringify({
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 1,
      results: [{ caseName: "c", passed: true, turns: 1, elapsedMs: 1, maxTurns: 0 }],
    });
    expect(() => parseEvalReport(bad)).toThrow(/maxTurns: expected a positive integer/);
  });

  it("keeps the field order stable and adds only what a run has", () => {
    expect(Object.keys(JSON.parse(formatEvalReport("s.json", summary([true]))))).toEqual([
      "set",
      "passRate",
      "totalTurns",
      "totalElapsedMs",
      "results",
    ]);

    const settings = evalRunSettings({ ...base, compress: 24 }, { caseTimeoutMs: 1800, retries: 1, runs: 5 });
    expect(settings).toEqual({ maxTurns: 40, dangerLevel: 3, retries: 1, runs: 5, timeoutMs: 1800, compress: 24 });
    expect(evalRunSettings(base, {})).toEqual({ maxTurns: 40, dangerLevel: 3, retries: 0, runs: 1 });
    expect(evalRunSettings({ ...base, backend: "sandbox", sandboxReadIsolation: true }, {})).toMatchObject({
      backend: "sandbox",
      sandboxReadIsolation: true,
    });

    const withSettings = JSON.parse(formatEvalReport("s.json", summary([true]), { settings }));
    expect(Object.keys(withSettings)).toEqual(["set", "passRate", "totalTurns", "totalElapsedMs", "results", "settings"]);
  });

  it("defaults eval runs to sandbox + host read isolation when available", () => {
    expect(evalBackendChoice({}, true)).toEqual({ backend: "sandbox", sandboxReadIsolation: true });
    expect(evalBackendChoice({ backend: "local" }, true)).toEqual({ backend: "local" });
    expect(evalBackendChoice({ sandbox: "workspace" }, true)).toEqual({
      backend: "sandbox",
      sandboxReadIsolation: true,
    });
    expect(evalBackendChoice({ backend: "sandbox" }, false, "linux")).toMatchObject({
      backend: "sandbox",
      sandboxReadIsolation: true,
      sandboxUnavailable: expect.stringContaining("bubblewrap"),
    });
  });

  it("reports why the default fell back to local when no sandbox is available", () => {
    const choice = evalBackendChoice({}, false, "linux");
    expect(choice.backend).toBe("local");
    expect(choice.fallbackReason).toContain("bubblewrap");
    expect(evalBackendRefusal(choice)).toBeUndefined();
  });

  it("--sandbox strict demands sandbox and refuses to fall back", () => {
    expect(evalBackendChoice({ sandbox: "strict" }, true, "linux")).toEqual({
      backend: "sandbox",
      sandboxReadIsolation: true,
    });
    const refused = evalBackendChoice({ sandbox: "strict" }, false, "linux");
    expect(refused.backend).toBe("sandbox");
    expect(refused.strictUnavailable).toContain("bubblewrap");
    expect(evalBackendRefusal(refused)).toBe(refused.strictUnavailable);
  });

  it("explicit --backend sandbox / --sandbox workspace refuse before spending model calls when unavailable", () => {
    for (const args of [{ backend: "sandbox" as const }, { sandbox: "workspace" as const }]) {
      const refused = evalBackendChoice(args, false, "linux");
      expect(refused.backend).toBe("sandbox");
      expect(refused.fallbackReason).toBeUndefined();
      expect(refused.sandboxUnavailable).toContain("bubblewrap");
      expect(evalBackendRefusal(refused)).toBe(refused.sandboxUnavailable);
    }
    expect(evalBackendRefusal(evalBackendChoice({ backend: "sandbox" }, true, "linux"))).toBeUndefined();
    expect(evalBackendRefusal(evalBackendChoice({ backend: "local" }, false, "linux"))).toBeUndefined();
  });

  it("fills in what a hand-written baseline leaves out and ignores other blocks", () => {
    const text = JSON.stringify({
      set: "s.json",
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 1,
      results: [{ caseName: "c0", passed: true, turns: 1, elapsedMs: 1 }],
      settings: {},
      compare: {},
    });
    expect(parseEvalReport(text).results[0]).toEqual({ caseName: "c0", passed: true, turns: 1, elapsedMs: 1, attempts: 1, timedOut: false });
  });

  it("rejects a malformed report with the location of the fault", () => {
    expect(() => parseEvalReport("{ nope")).toThrow(/not valid JSON/);
    expect(() => parseEvalReport(JSON.stringify({ passRate: 1, totalTurns: 0, totalElapsedMs: 0 }))).toThrow(
      /results: expected an array/,
    );
    const badFlag = JSON.stringify({ passRate: 1, totalTurns: 1, totalElapsedMs: 1, results: [{ caseName: "c0", passed: "yes", turns: 1, elapsedMs: 1 }] });
    expect(() => parseEvalReport(badFlag, "baseline.json")).toThrow(/baseline\.json\.results\[0\]\.passed: expected a boolean/);
    const badTime = JSON.stringify({ passRate: 1, totalTurns: 1, totalElapsedMs: 1, results: [{ caseName: "c0", passed: true, turns: 1, elapsedMs: -5 }] });
    expect(() => parseEvalReport(badTime)).toThrow(/elapsedMs: expected a non-negative number/);
  });

  it("saves under a directory that does not exist yet and loads it back", () => {
    const path = join(tempDir(), "nested", "baseline.json");
    const report = formatEvalReport("evals/hard.json", saved);

    writeEvalReport(path, report);

    expect(readFileSync(path, "utf8")).toBe(report);
    expect(loadEvalReport(path)).toEqual({ set: "evals/hard.json", summary: saved });
  });

  it("names a baseline it cannot read", () => {
    const missing = join(tempDir(), "missing.json");
    expect(() => loadEvalReport(missing)).toThrow(`eval baseline ${missing}: not readable`);
    const broken = join(tempDir(), "broken.json");
    writeFileSync(broken, "{ nope");
    expect(() => loadEvalReport(broken)).toThrow(/broken\.json: not valid JSON/);
  });
});

describe("comparison with a saved report", () => {
  const baseline: EvalSummary = {
    passRate: 1,
    totalTurns: 10,
    totalElapsedMs: 1000,
    totalUsage: { promptTokens: 1200, completionTokens: 300, totalTokens: 1500 },
    results: [
      { caseName: "c0", passed: true, turns: 6, elapsedMs: 600, attempts: 1, timedOut: false, usage: usage(1000) },
      { caseName: "c1", passed: true, turns: 4, elapsedMs: 400, attempts: 1, timedOut: false, usage: usage(500) },
    ],
  };
  const cheaper: EvalSummary = {
    passRate: 1,
    totalTurns: 9,
    totalElapsedMs: 850,
    totalUsage: { promptTokens: 1080, completionTokens: 270, totalTokens: 1350 },
    results: [
      { caseName: "c0", passed: true, turns: 5, elapsedMs: 500, attempts: 1, timedOut: false, usage: usage(900) },
      { caseName: "c1", passed: true, turns: 4, elapsedMs: 350, attempts: 1, timedOut: false, usage: usage(450) },
    ],
  };

  it("judges the totals and shows where the difference is", () => {
    const comparison = compareEvalRuns("evals/hard.json", baseline, cheaper);
    expect(comparison.baselineSet).toBe("evals/hard.json");
    expect(comparison.judgement.verdict).toBe("better");
    expect(comparison.judgement.tokensDelta).toBe(-150);
    expect(comparison.cases).toEqual([
      {
        caseName: "c0",
        baseline: { passed: true, turns: 6, elapsedMs: 600, usage: usage(1000), runs: 1 },
        candidate: { passed: true, turns: 5, elapsedMs: 500, usage: usage(900), runs: 1 },
        turnsDelta: -1,
        elapsedMsDelta: -100,
        tokensDelta: -100,
      },
      {
        caseName: "c1",
        baseline: { passed: true, turns: 4, elapsedMs: 400, usage: usage(500), runs: 1 },
        candidate: { passed: true, turns: 4, elapsedMs: 350, usage: usage(450), runs: 1 },
        turnsDelta: 0,
        elapsedMsDelta: -50,
        tokensDelta: -50,
      },
    ]);
    expect(comparison).not.toHaveProperty("warning");
  });

  it("counts tokens only when both sides measured them", () => {
    // Same work as `cheaper`, but the provider never reported usage.
    const blind: EvalSummary = {
      passRate: 1,
      totalTurns: 9,
      totalElapsedMs: 850,
      results: [
        { caseName: "c0", passed: true, turns: 5, elapsedMs: 500, attempts: 1, timedOut: false },
        { caseName: "c1", passed: true, turns: 4, elapsedMs: 350, attempts: 1, timedOut: false },
      ],
    };
    const comparison = compareEvalRuns("s.json", baseline, blind);
    expect(comparison.judgement).not.toHaveProperty("tokensDelta");
    expect(comparison.cases[0]).not.toHaveProperty("tokensDelta");
  });

  it("flags runs that do not cover the same cases", () => {
    const extra: EvalSummary = { ...cheaper, results: [...cheaper.results, { caseName: "c2", passed: true, turns: 1, elapsedMs: 10, attempts: 1, timedOut: false }] };
    const comparison = compareEvalRuns("s.json", baseline, extra);
    expect(comparison.warning).toMatch(/do not cover the same cases/);
    expect(comparison.cases[2]).toEqual({ caseName: "c2", candidate: { passed: true, turns: 1, elapsedMs: 10, runs: 1 } });
  });

  it("formats a comparison for the progress channel", () => {
    const text = formatEvalComparison(compareEvalRuns("evals/hard.json", baseline, cheaper));
    const lines = text.split("\n");
    expect(lines[0]).toBe("[eval] compared with evals/hard.json");
    expect(lines[1]).toBe("Verdict: better");
    expect(lines[2]).toBe("  - same pass rate at lower cost");
    expect(lines[3]).toBe("  c0: PASS→PASS  turns 6→5 (-1)  time 600ms→500ms (-100ms)  tokens 1000→900 (-100)");
    expect(lines[4]).toBe("  c1: PASS→PASS  turns 4→4 (=)  time 400ms→350ms (-50ms)  tokens 500→450 (-50)");
  });

  it("keeps the exit code about passing, not about cost", () => {
    const settings = evalRunSettings(base, {});
    const greenButCostlier: EvalSummary = { ...baseline, totalTurns: 20, results: baseline.results.map((r) => ({ ...r, turns: r.turns * 2 })) };

    const outcome = finishEvalRun("s.json", greenButCostlier, { settings, baseline: { set: "s.json", summary: cheaper } });

    // Every case passed, so exit 0; the regression is in the comparison for a human to read.
    expect(outcome.exitCode).toBe(0);
    expect(outcome.comparison?.judgement.verdict).toBe("worse");
    const parsed = JSON.parse(outcome.report) as { compare?: unknown; settings?: unknown };
    expect(parsed.settings).toEqual(settings);
    expect(parsed.compare).toEqual(outcome.comparison);
  });

  it("leaves the report without a comparison when no baseline is given", () => {
    const outcome = finishEvalRun("s.json", summary([true]), { settings: evalRunSettings(base, {}) });
    expect(outcome.comparison).toBeUndefined();
    expect(JSON.parse(outcome.report)).not.toHaveProperty("compare");
    expect(finishEvalRun("s.json", summary([false]), { settings: evalRunSettings(base, {}) }).exitCode).toBe(1);
  });
});

/** A sampled set of one case, built from its samples the way a run would. */
function sampledCase(name: string, samples: EvalSample[]): EvalSummary {
  const result = aggregateSamples(name, samples);
  return {
    passRate: result.passRate ?? (result.passed ? 1 : 0),
    totalTurns: result.turns,
    totalElapsedMs: result.elapsedMs,
    ...(result.usage ? { totalUsage: result.usage } : {}),
    results: [result],
  };
}
const pass = (turns: number, elapsedMs: number, tokens: number): EvalSample => ({
  passed: true,
  turns,
  elapsedMs,
  attempts: 1,
  timedOut: false,
  usage: usage(tokens),
});

describe("sampled reports", () => {
  const sampled = sampledCase("c0", [pass(3, 9000, 1300), pass(2, 6000, 1200), pass(3, 8000, 1250)]);

  it("writes a sampled case with its samples and the observed spread", () => {
    const report = JSON.parse(formatEvalReport("s.json", sampled, { settings: evalRunSettings(base, { runs: 3 }) }));

    expect(Object.keys(report)).toEqual([
      "set",
      "passRate",
      "totalTurns",
      "totalElapsedMs",
      "totalUsage",
      "results",
      "spread",
      "settings",
    ]);
    expect(report.settings.runs).toBe(3);
    expect(report.spread).toEqual({ runs: 3, turns: 1, elapsedMs: 3000, tokens: 100 });
    expect(report.results[0]).toMatchObject({ caseName: "c0", passed: true, passRate: 1, turns: 2.7, elapsedMs: 7667, attempts: 3 });
    expect(report.results[0].samples.map((s: { turns: number }) => s.turns)).toEqual([3, 2, 3]);
    expect(report.results[0].samples[0]).toMatchObject({ passed: true, attempts: 1, timedOut: false, usage: { totalTokens: 1300 } });
  });

  it("leaves an unsampled report exactly as it was", () => {
    const report = JSON.parse(formatEvalReport("s.json", summary([true]), { settings: evalRunSettings(base, {}) }));
    expect(Object.keys(report)).toEqual(["set", "passRate", "totalTurns", "totalElapsedMs", "results", "settings"]);
    expect(report.results[0]).not.toHaveProperty("samples");
    expect(report.settings).toEqual({ maxTurns: 40, dangerLevel: 3, retries: 0, runs: 1 });
  });

  it("reads a sampled report back, samples included", () => {
    expect(parseEvalReport(formatEvalReport("s.json", sampled))).toEqual(sampled);
  });

  it("derives a missing pass rate from the samples", () => {
    const text = JSON.stringify({
      passRate: 0.5,
      totalTurns: 1.5,
      totalElapsedMs: 50,
      results: [
        {
          caseName: "c0",
          passed: false,
          turns: 1.5,
          elapsedMs: 50,
          samples: [
            { passed: true, turns: 1, elapsedMs: 40 },
            { passed: false, turns: 2, elapsedMs: 60, reason: "error" },
          ],
        },
      ],
    });
    expect(parseEvalReport(text).results[0]).toMatchObject({
      passed: false,
      passRate: 0.5,
      samples: [{ passed: true }, { passed: false, reason: "error" }],
    });
  });

  it("rejects a broken samples block with the location of the fault", () => {
    const withSamples = (samples: unknown[]): string =>
      JSON.stringify({ passRate: 1, totalTurns: 1, totalElapsedMs: 1, results: [{ caseName: "c0", passed: true, turns: 1, elapsedMs: 1, samples }] });
    expect(() => parseEvalReport(withSamples([{ passed: true, turns: 1, elapsedMs: 1 }]))).toThrow(
      /results\[0\]\.samples: expected at least two samples/,
    );
    expect(() =>
      parseEvalReport(withSamples([{ passed: true, turns: 1, elapsedMs: 1 }, { passed: true, turns: -1, elapsedMs: 1 }])),
    ).toThrow(/results\[0\]\.samples\[1\]\.turns: expected a non-negative number/);
  });

  it("shows a sampled case as a count of passes and carries the noise", () => {
    const first = sampledCase("c0", [pass(3, 9000, 1300), pass(2, 6000, 1200), { ...pass(3, 8000, 1250), passed: false, reason: "error" }]);
    const second = sampledCase("c0", [pass(2, 6000, 1100), pass(2, 5500, 1150), pass(2, 5800, 1120)]);

    const comparison = compareEvalRuns("s.json", first, second);

    expect(comparison.cases[0]).toMatchObject({
      baseline: { passed: false, passRate: 2 / 3, runs: 3, turns: 2.7 },
      candidate: { passed: true, passRate: 1, runs: 3, turns: 2 },
      turnsDelta: -0.7,
    });
    expect(comparison.judgement.noise).toEqual({ runs: { baseline: 3, candidate: 3 }, turns: 0.9, elapsedMs: 2481, tokens: 90 });
    const lines = formatEvalComparison(comparison).split("\n");
    expect(lines[1]).toBe("Verdict: better");
    expect(lines[2]).toBe("  - pass rate up by 0.3333 with no cost regression");
    expect(lines).toContain(
      "  - pass rate is a share of samples per case (baseline 3, candidate 3); read it as a count, not a rate",
    );
    expect(lines).toContain("  c0: 2/3 pass→3/3 pass  turns 2.7→2 (-0.7)  time 7667ms→5767ms (-1900ms)  tokens 1250→1123 (-127)");
  });

  it("says so when two sampled runs differ only within the noise", () => {
    const first = sampledCase("c0", [pass(3, 9000, 1300), pass(2, 6000, 1200), pass(3, 8000, 1250)]);
    const second = sampledCase("c0", [pass(2, 6000, 1100), pass(2, 5500, 1150), pass(2, 5800, 1120)]);

    const comparison = compareEvalRuns("s.json", first, second);

    expect(comparison.judgement.verdict).toBe("equal");
    const lines = formatEvalComparison(comparison).split("\n");
    expect(lines[1]).toBe("Verdict: equal");
    expect(lines).toContain("  - same pass rate; the cost differences are within run-to-run noise");
    expect(lines).toContain("  - run-to-run noise (3 samples per case on each side): turns ±0.9, time ±2481ms, tokens ±90");
    // The per-case line still shows the raw numbers, so a reader can see what was dismissed.
    expect(lines.at(-1)).toBe("  c0: 3/3 pass→3/3 pass  turns 2.7→2 (-0.7)  time 7667ms→5767ms (-1900ms)  tokens 1250→1123 (-127)");
  });

  it("flags a side that was not sampled instead of trusting one run", () => {
    // The same saving that reads as noise above, now from a candidate that ran once.
    const once: EvalSummary = {
      passRate: 1,
      totalTurns: 2,
      totalElapsedMs: 5767,
      results: [{ caseName: "c0", passed: true, turns: 2, elapsedMs: 5767, attempts: 1, timedOut: false }],
    };

    const comparison = compareEvalRuns("s.json", sampled, once);

    expect(comparison.judgement.verdict).toBe("equal");
    expect(comparison.judgement.noise?.runs).toEqual({ baseline: 3, candidate: 1 });
    const lines = formatEvalComparison(comparison).split("\n");
    expect(lines).toContain("  - run-to-run noise (3 baseline and 1 candidate samples per case): turns ±2.9, time ±7590ms");
    expect(lines).toContain(
      "  - the candidate was not sampled, so its noise is taken to equal the sampled side's; sample it with --eval-runs before trusting a cost verdict",
    );
  });
});

describe("AU-162 eval infrastructure error reporting", () => {
  const infra: EvalSummary = {
    passRate: 1,
    totalTurns: 14,
    totalElapsedMs: 100,
    infraErrors: 1,
    results: [
      {
        caseName: "c0",
        passed: true,
        turns: 14,
        elapsedMs: 100,
        attempts: 1,
        timedOut: false,
        reason: "error",
        terminationReason: "error",
        infraError: true,
      },
    ],
  };

  it("writes terminationReason, infraError and infraErrors, and round-trips them", () => {
    const text = formatEvalReport("s.json", infra);
    const raw = JSON.parse(text) as { infraErrors: number; results: Record<string, unknown>[] };
    expect(raw.infraErrors).toBe(1);
    expect(raw.results[0]).toMatchObject({ passed: true, reason: "error", terminationReason: "error", infraError: true });
    expect(parseEvalReport(text)).toEqual(infra);
  });

  it("rejects malformed infrastructure fields with their location", () => {
    const badTerm = JSON.stringify({
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 1,
      results: [{ caseName: "c", passed: true, turns: 1, elapsedMs: 1, terminationReason: "weird" }],
    });
    expect(() => parseEvalReport(badTerm)).toThrow(/terminationReason: expected a termination reason/);
    const badFlag = JSON.stringify({
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 1,
      results: [{ caseName: "c", passed: true, turns: 1, elapsedMs: 1, infraError: "yes" }],
    });
    expect(() => parseEvalReport(badFlag)).toThrow(/infraError: expected a boolean/);
    const badCount = JSON.stringify({
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 1,
      infraErrors: 1.5,
      results: [{ caseName: "c", passed: true, turns: 1, elapsedMs: 1 }],
    });
    expect(() => parseEvalReport(badCount)).toThrow(/infraErrors: expected a non-negative integer/);
  });

  it("marks infrastructure errors in comparison status", () => {
    const base: EvalSummary = {
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 10,
      results: [{ caseName: "c0", passed: true, turns: 1, elapsedMs: 10, attempts: 1, timedOut: false }],
    };
    const cand: EvalSummary = {
      passRate: 1,
      totalTurns: 1,
      totalElapsedMs: 10,
      infraErrors: 1,
      results: [
        { caseName: "c0", passed: true, turns: 1, elapsedMs: 10, attempts: 1, timedOut: false, terminationReason: "error", infraError: true },
      ],
    };
    const comparison = compareEvalRuns("s.json", base, cand);
    expect(comparison.cases[0]?.candidate?.infraError).toBe(true);
    const lines = formatEvalComparison(comparison).split("\n");
    expect(lines.at(-1)).toContain("PASS→PASS [infra error]");
  });
});

describe("AU-154 eval isolation fallback visibility", () => {
  it("warns that implicit local fallback is not a filesystem sandbox and points to --sandbox strict", () => {
    const reason = "workspace sandbox is unavailable: bubblewrap (bwrap) was not found";
    const notice = evalSandboxFallbackNotice(reason);
    expect(notice).toContain(reason);
    expect(notice).toContain("NOT an OS filesystem sandbox");
    expect(notice).toContain("--sandbox strict");
    expect(notice).toContain("exit 2");
    expect(notice).toContain("--backend local");
  });

  it("records sandboxFallback in settings only for implicit fallback, not explicit local opt-out", () => {
    expect(evalRunSettings({ ...base, backend: "local" as const, sandboxFallback: true }, {}).sandboxFallback).toBe(true);
    expect(evalRunSettings({ ...base, backend: "local" as const }, {}).sandboxFallback).toBeUndefined();
    expect(evalBackendChoice({ backend: "local" }, false, "linux").fallbackReason).toBeUndefined();
    expect(evalBackendChoice({}, false, "linux").fallbackReason).toBeDefined();
  });

  it("keeps reports with settings.sandboxFallback readable by parseEvalReport", () => {
    const text = formatEvalReport("evals/real.json", summary([true]), {
      settings: evalRunSettings({ ...base, backend: "local" as const, sandboxFallback: true }, {}),
    });
    const raw = JSON.parse(text) as { settings?: Record<string, unknown> };
    expect(raw.settings?.sandboxFallback).toBe(true);
    expect(raw.settings?.backend).toBe("local");
    expect(parseEvalReport(text).passRate).toBe(1);
  });
});
