import { describe, expect, it } from "vitest";
import { DEFAULT_DANGER_LEVEL, effectiveRepoMap, parseArgs, resolveDangerLevel } from "../src/cli/args.js";

describe("danger level default", () => {
  it("defaults to D1 instead of D3", () => {
    expect(DEFAULT_DANGER_LEVEL).toBe(1);
    expect(resolveDangerLevel(undefined)).toBe(1);
  });

  it("keeps an explicit level, including D0", () => {
    expect(resolveDangerLevel(0)).toBe(0);
    expect(resolveDangerLevel(3)).toBe(3);
  });
});

describe("parseArgs", () => {
  it("parses -C as the working directory", () => {
    const args = parseArgs(["-p", "-C", "/tmp/ws", "build it"]);
    expect(args.nonInteractive).toBe(true);
    expect(args.cwd).toBe("/tmp/ws");
    expect(args.goal).toBe("build it");
  });

  it("parses --cwd as an alias", () => {
    const args = parseArgs(["--cwd", "/tmp/ws2", "goal"]);
    expect(args.cwd).toBe("/tmp/ws2");
  });

  it("leaves cwd undefined when not given", () => {
    const args = parseArgs(["goal"]);
    expect(args.cwd).toBeUndefined();
  });

  it("parses an explicit read-only danger level of zero", () => {
    expect(parseArgs(["--danger-level", "0", "goal"]).dangerLevel).toBe(0);
    expect(parseArgs(["--danger-level", "3", "goal"]).dangerLevel).toBe(3);
  });

  it("parses --version", () => {
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["goal"]).version).toBe(false);
  });

  it("parses --dream --out and --apply as separate value flags", () => {
    const out = parseArgs(["--dream", "--log-dir", ".auriga/runs", "--out", ".auriga/dream-1"]);
    expect(out.dream).toBe(true);
    expect(out.logDir).toBe(".auriga/runs");
    expect(out.out).toBe(".auriga/dream-1");
    expect(out.apply).toBeUndefined();

    const apply = parseArgs(["--dream", "--apply", ".auriga/dream-1"]);
    expect(apply.apply).toBe(".auriga/dream-1");
    expect(apply.out).toBeUndefined();
  });

  it("keeps --out and --apply out of the goal", () => {
    const args = parseArgs(["--dream", "--out", "dir", "--apply", "dir"]);
    expect(args.goal).toBe("");
    expect(args.out).toBe("dir");
    expect(args.apply).toBe("dir");
  });

  it("parses --memory-rollback and requires a value", () => {
    expect(parseArgs(["--memory-rollback", "snap.jsonl"]).memoryRollback).toBe("snap.jsonl");
    expect(parseArgs(["--memory-rollback"]).usageError).toContain("requires a value");
  });

  it("parses --strategy-rollback and requires a value", () => {
    expect(parseArgs(["--strategy", "s.json", "--strategy-rollback", "2"]).strategyRollback).toBe("2");
    expect(parseArgs(["--strategy-rollback"]).usageError).toContain("requires a value");
  });

  it("parses --eval-memory-ab as a value flag", () => {
    expect(parseArgs(["--eval-memory-ab", "evals/memory-ab"]).evalMemoryAb).toBe("evals/memory-ab");
    expect(parseArgs(["goal"]).evalMemoryAb).toBeUndefined();
  });

  it("parses --pipeline-rollback and requires a value", () => {
    expect(parseArgs(["--pipeline-file", "p.json", "--pipeline-rollback", "2"]).pipelineRollback).toBe("2");
    expect(parseArgs(["--pipeline-rollback"]).usageError).toContain("--pipeline-rollback requires a value");
  });

  it("parses --improve-proposal and rejects unknown generators", () => {
    expect(parseArgs(["--improve-proposal", "strategy", "--improve"]).improveProposal).toBe("strategy");
    expect(parseArgs(["--improve-proposal", "prompt", "--improve"]).improveProposal).toBe("prompt");
    expect(parseArgs(["--improve-proposal", "other", "--improve"]).usageError).toContain("improve-proposal");
    expect(parseArgs(["--improve-proposal"]).usageError).toContain("improve-proposal");
  });

  it("parses --improve-pipeline and requires a module path", () => {
    expect(parseArgs(["--improve-pipeline", "./p.mjs", "--improve"]).improvePipeline).toBe("./p.mjs");
    expect(parseArgs(["--improve-pipeline"]).usageError).toContain("--improve-pipeline requires a value");
  });

  it("defaults and parses --pipeline-file", () => {
    expect(parseArgs(["--improve"]).pipelineFile).toBe(".auriga/pipeline.json");
    expect(parseArgs(["--pipeline-file", "/tmp/pipe.json", "--improve"]).pipelineFile).toBe("/tmp/pipe.json");
  });

  it("parses the --improve-budget-* flags", () => {
    const args = parseArgs([
      "--improve",
      "--improve-budget-runs",
      "40",
      "--improve-budget-turns",
      "80",
      "--improve-budget-time",
      "1800000",
      "--improve-budget-tokens",
      "2000000",
    ]);
    expect(args.improveBudgetRuns).toBe(40);
    expect(args.improveBudgetTurns).toBe(80);
    expect(args.improveBudgetTime).toBe(1_800_000);
    expect(args.improveBudgetTokens).toBe(2_000_000);
    expect(parseArgs(["goal"]).improveBudgetRuns).toBeUndefined();
  });

  it("keeps a budget flag value out of the goal and the subcommand slot", () => {
    const args = parseArgs(["--improve-budget-runs", "12", "doctor"]);
    expect(args.improveBudgetRuns).toBe(12);
    expect(args.command).toBe("doctor");
    expect(args.goal).toBe("");
  });

  it("records a usage error for a bad or missing budget value", () => {
    expect(parseArgs(["--improve-budget-runs", "0"]).usageError).toContain("positive integer");
    expect(parseArgs(["--improve-budget-turns", "many"]).usageError).toContain('got "many"');
    expect(parseArgs(["--improve-budget-time", "1.5"]).usageError).toContain("positive integer");
    expect(parseArgs(["--improve-budget-tokens"]).usageError).toContain("requires a value");
  });

  it("parses --backend and rejects conflicting sandbox modes", () => {
    const sandbox = parseArgs(["-p", "--backend", "sandbox", "go"]);
    expect(sandbox.backend).toBe("sandbox");
    expect(sandbox.usageError).toBeUndefined();
    expect(parseArgs(["--backend", "local", "go"]).backend).toBe("local");
    expect(parseArgs(["--backend", "ssh", "go"]).usageError).toContain("--backend");
    expect(parseArgs(["--backend"]).usageError).toContain("--backend requires");
    expect(parseArgs(["--backend", "local", "--sandbox", "workspace", "go"]).usageError).toContain("conflicts");
    expect(parseArgs(["--backend", "sandbox", "--sandbox", "off", "go"]).usageError).toContain("conflicts");
    const legacy = parseArgs(["--sandbox", "workspace", "go"]);
    expect(legacy.backend).toBeUndefined();
    expect(legacy.sandbox).toBe("workspace");
    const strict = parseArgs(["--sandbox", "strict", "go"]);
    expect(strict.sandbox).toBe("strict");
    expect(strict.usageError).toBeUndefined();
    expect(parseArgs(["--backend", "local", "--sandbox", "strict", "go"]).usageError).toContain("conflicts");
    expect(parseArgs(["--sandbox", "strict", "--sandbox-read-isolation", "go"]).usageError).toBeUndefined();
  });

  it("parses repo map flags and rejects invalid budgets", () => {
    const args = parseArgs(["--repo-map", "--repo-map-tokens", "1500", "--repo-map-symbols", "80", "goal"]);
    expect(args.repoMap).toEqual({ maxTokens: 1500, maxSymbols: 80 });
    expect(args.goal).toBe("goal");
    expect(parseArgs(["--repo-map-tokens", "100", "goal"]).repoMap).toEqual({ maxTokens: 100 });
    expect(parseArgs(["--repo-map-tokens", "0"]).usageError).toContain("positive integer");
    expect(parseArgs(["--repo-map-symbols"]).usageError).toContain("requires a value");
    expect(parseArgs(["goal"]).repoMap).toBeUndefined();
  });

  it("defaults the repo map on and supports --no-repo-map", () => {
    expect(effectiveRepoMap(parseArgs(["goal"]))).toEqual({});
    expect(effectiveRepoMap(parseArgs(["--repo-map", "goal"]))).toEqual({});
    expect(effectiveRepoMap(parseArgs(["--repo-map-tokens", "500", "goal"]))).toEqual({ maxTokens: 500 });
    expect(effectiveRepoMap(parseArgs(["--no-repo-map", "goal"]))).toBeUndefined();
    const noMap = parseArgs(["--no-repo-map", "goal"]);
    expect(noMap.noRepoMap).toBe(true);
    expect(noMap.usageError).toBeUndefined();
    expect(parseArgs(["--repo-map", "--no-repo-map", "goal"]).usageError).toContain("conflict");
    expect(parseArgs(["--repo-map-tokens", "500", "--no-repo-map", "goal"]).usageError).toContain("conflict");
  });

  it("does not treat the boolean --repo-map flag as consuming the next token", () => {
    const args = parseArgs(["--repo-map", "plan", "approve", "plan-1"]);
    expect(args.command).toBe("plan");
    expect(args.goal).toBe("approve plan-1");
  });

  it("parses plan mode and plan/checkpoint subcommands", () => {
    expect(parseArgs(["--plan", "goal"]).planMode).toBe(true);
    expect(parseArgs(["goal"]).planMode).toBeUndefined();
    expect(parseArgs(["plan", "approve", "plan-1"]).command).toBe("plan");
    expect(parseArgs(["plan", "approve", "plan-1"]).goal).toBe("approve plan-1");
    expect(parseArgs(["checkpoint", "restore", "cp-1", "--out", "/tmp/restore"]).command).toBe("checkpoint");
  });

  it("parses --model-config and keeps it out of the goal", () => {
    const args = parseArgs(["-p", "--model-config", "/tmp/model.json", "do it"]);
    expect(args.modelConfig).toBe("/tmp/model.json");
    expect(args.goal).toBe("do it");
  });

  it("parses sessions helper flags --project, --failure and --at", () => {
    const args = parseArgs(["sessions", "search", "x", "--project", "/tmp/ws", "--failure", "permission", "--at", "4"]);
    expect(args.command).toBe("sessions");
    expect(args.project).toBe("/tmp/ws");
    expect(args.failure).toBe("permission");
    expect(args.at).toBe(4);
    expect(args.goal).toBe("search x");
    expect(parseArgs(["sessions", "fork", "last", "--at", "0"]).usageError).toMatch(/--at: expected a positive integer/);
  });

  it("parses --fallback-models as a comma-separated chain", () => {
    const args = parseArgs(["-p", "--fallback-models", "backup, backup2", "do it"]);
    expect(args.fallbackModels).toEqual(["backup", "backup2"]);
    expect(args.goal).toBe("do it");
    expect(parseArgs(["-p", "--fallback-models", " "]).usageError).toMatch(/--fallback-models requires/);
    expect(parseArgs(["-p", "--fallback-models"]).usageError).toMatch(/--fallback-models requires/);
  });

  it("parses --mock as an explicit opt-in", () => {
    expect(parseArgs(["-p", "--mock", "goal"]).mock).toBe(true);
    expect(parseArgs(["-p", "goal"]).mock).toBeUndefined();
  });

  it("parses help without turning it into a goal", () => {
    const args = parseArgs(["--help"]);
    expect(args.help).toBe(true);
    expect(args.goal).toBe("");
    expect(parseArgs(["-h"]).help).toBe(true);
  });

  it("parses machine-readable and progress flags", () => {
    const args = parseArgs(["-p", "--json", "--progress", "--quiet", "goal"]);
    expect(args.json).toBe(true);
    expect(args.progress).toBe(true);
    expect(args.quiet).toBe(true);
    expect(parseArgs(["--verbose", "goal"]).verbose).toBe(true);
  });

  it("parses --output-format and keeps --json separate", () => {
    expect(parseArgs(["--output-format", "json", "goal"]).outputFormat).toBe("json");
    expect(parseArgs(["--output-format", "text", "goal"]).outputFormat).toBe("text");
    expect(parseArgs(["--output-format", "stream-json", "goal"]).outputFormat).toBe("stream-json");
    expect(parseArgs(["goal"]).outputFormat).toBeUndefined();
    expect(parseArgs(["--json", "goal"]).json).toBe(true);
    expect(parseArgs(["--json", "goal"]).outputFormat).toBeUndefined();
  });

  it("records a usage error for a bad or missing --output-format value", () => {
    expect(parseArgs(["--output-format", "xml", "goal"]).usageError).toContain('unknown value "xml"');
    expect(parseArgs(["--output-format"]).usageError).toContain("requires a value");
    expect(parseArgs(["goal"]).usageError).toBeUndefined();
  });

  it("maps the permission aliases onto --danger-level 3", () => {
    expect(parseArgs(["--dangerously-skip-permissions", "goal"]).dangerLevel).toBe(3);
    expect(parseArgs(["--permission-mode", "bypassPermissions", "goal"]).dangerLevel).toBe(3);
    expect(parseArgs(["--permission-mode", "bypassPermissions", "--danger-level", "0", "goal"]).dangerLevel).toBe(3);
  });

  it("keeps the current level for --permission-mode default", () => {
    expect(parseArgs(["--permission-mode", "default", "goal"]).dangerLevel).toBeUndefined();
    expect(parseArgs(["--permission-mode", "default", "--danger-level", "1", "goal"]).dangerLevel).toBe(1);
    expect(parseArgs(["--danger-level", "1", "--permission-mode", "default", "goal"]).dangerLevel).toBe(1);
  });

  it("records a usage error for a bad or missing --permission-mode value", () => {
    expect(parseArgs(["--permission-mode", "yolo", "goal"]).usageError).toContain('unknown value "yolo"');
    expect(parseArgs(["--permission-mode"]).usageError).toContain("requires a value");
  });

  it("records unknown dash options", () => {
    expect(parseArgs(["--unknown", "goal"]).unknownOption).toBe("--unknown");
    expect(parseArgs(["goal"]).unknownOption).toBeUndefined();
  });

  it("treats every token after -- as prompt text", () => {
    const args = parseArgs(["-p", "--", "say --hi"]);
    expect(args.goal).toBe("say --hi");
    expect(args.unknownOption).toBeUndefined();
    expect(args.nonInteractive).toBe(true);
  });

  it("keeps positionals before -- and appends the ones after it", () => {
    const args = parseArgs(["-p", "first", "--", "--second", "-x"]);
    expect(args.goal).toBe("first --second -x");
    expect(args.unknownOption).toBeUndefined();
  });

  it("leaves the goal empty when -- is the last token", () => {
    const args = parseArgs(["-p", "--"]);
    expect(args.goal).toBe("");
    expect(args.unknownOption).toBeUndefined();
  });

  it("recognises a subcommand in the first positional slot", () => {
    const args = parseArgs(["doctor"]);
    expect(args.command).toBe("doctor");
    expect(args.goal).toBe("");
    expect(parseArgs(["doctor", "--model-config", "/tmp/m.json"]).modelConfig).toBe("/tmp/m.json");
    // `-p` takes no value, so `doctor` is still the first positional token.
    expect(parseArgs(["-p", "doctor"]).command).toBe("doctor");
    // Once a positional goal comes first, later words stay part of the goal.
    expect(parseArgs(["-p", "fix", "doctor"]).command).toBeUndefined();
    expect(parseArgs(["-p", "fix", "doctor"]).goal).toBe("fix doctor");
  });

  it("does not mistake an option value for a subcommand", () => {
    const args = parseArgs(["-C", "doctor", "goal"]);
    expect(args.command).toBeUndefined();
    expect(args.cwd).toBe("doctor");
    expect(args.goal).toBe("goal");
  });

  it("keeps a subcommand after -- as prompt text", () => {
    const args = parseArgs(["-p", "--", "doctor"]);
    expect(args.command).toBeUndefined();
    expect(args.goal).toBe("doctor");
  });
});

describe("--tool-timeout", () => {
  it("parses a non-negative integer, including zero to disable the guard", () => {
    expect(parseArgs(["goal"]).toolTimeoutMs).toBeUndefined();
    expect(parseArgs(["--tool-timeout", "90000", "goal"]).toolTimeoutMs).toBe(90_000);
    expect(parseArgs(["--tool-timeout", "0", "goal"]).toolTimeoutMs).toBe(0);
    expect(parseArgs(["goal"]).usageError).toBeUndefined();
  });

  it("rejects missing and invalid values as usage errors", () => {
    expect(parseArgs(["--tool-timeout"]).usageError).toContain("requires a value");
    expect(parseArgs(["--tool-timeout", "-1", "goal"]).usageError).toContain("non-negative integer");
    expect(parseArgs(["--tool-timeout", "1.5", "goal"]).usageError).toContain("non-negative integer");
    expect(parseArgs(["--tool-timeout", "abc", "goal"]).usageError).toContain("non-negative integer");
  });
});

describe("--mcp-sampling", () => {
  it("is opt-in and parses as a boolean flag", () => {
    expect(parseArgs(["goal"]).mcpSampling).toBeUndefined();
    expect(parseArgs(["--mcp-sampling", "goal"]).mcpSampling).toBe(true);
    expect(parseArgs(["-p", "--mcp-sampling", "goal"])).toMatchObject({ nonInteractive: true, mcpSampling: true, goal: "goal" });
  });
});
