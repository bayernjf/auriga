import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { getBaselineEvalSet } from "../src/eval/eval-set.js";
import { loadEvalSet, parseEvalSet } from "../src/eval/load.js";
import { runEvalSet, type RunCase } from "../src/eval/runner.js";
import { runAgentLoop } from "../src/loop/loop.js";
import { InMemoryEventLog } from "../src/log/event-log.js";
import { MockAdapter } from "../src/model/mock.js";
import { FullReplayAssembler } from "../src/session.js";
import { writeFileTool } from "../src/tools/builtin/write-file.js";
import { DefaultToolExecutor } from "../src/tools/executor.js";
import { MapToolRegistry } from "../src/tools/registry.js";
import type { Message } from "../src/types.js";

const temps: string[] = [];
function tempDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `auriga-eval-load-${name}-`));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const VALID_DOC = JSON.stringify({
  version: 1,
  cases: [
    {
      name: "write",
      goal: "Create eval.txt containing ok.",
      setup: { files: { "seed.txt": "hello\n" } },
      checks: [
        { type: "completed" },
        { type: "file_equals", path: "eval.txt", expected: "ok" },
      ],
    },
    {
      name: "read",
      goal: "Read seed.txt and quote it.",
      checks: [{ type: "answer_matches", pattern: "hello" }],
    },
  ],
});

describe("parseEvalSet", () => {
  it("parses a valid document into runnable cases", () => {
    const cases = parseEvalSet(VALID_DOC);
    expect(cases).toHaveLength(2);
    expect(cases.map((c) => c.name)).toEqual(["write", "read"]);
    expect(typeof cases[0]!.check).toBe("function");
    expect(typeof cases[0]!.setup).toBe("function");
    expect(cases[1]!.setup).toBeUndefined();
  });

  it("rejects non-JSON input", () => {
    expect(() => parseEvalSet("{ not json")).toThrow(/not valid JSON/);
  });

  it("rejects a missing or unsupported version", () => {
    expect(() => parseEvalSet("{}")).toThrow(/expected \{"version": 1/);
    expect(() => parseEvalSet('{"version": 2, "cases": []}')).toThrow(/expected \{"version": 1/);
  });

  it("rejects a case with a missing name or goal", () => {
    expect(() =>
      parseEvalSet(JSON.stringify({ version: 1, cases: [{ goal: "g", checks: [{ type: "completed" }] }] })),
    ).toThrow(/\.name/);
    expect(() =>
      parseEvalSet(JSON.stringify({ version: 1, cases: [{ name: "n", checks: [{ type: "completed" }] }] })),
    ).toThrow(/\.goal/);
  });

  it("rejects an empty or missing checks array", () => {
    expect(() => parseEvalSet(JSON.stringify({ version: 1, cases: [{ name: "n", goal: "g" }] }))).toThrow(/\.checks/);
    expect(() => parseEvalSet(JSON.stringify({ version: 1, cases: [{ name: "n", goal: "g", checks: [] }] }))).toThrow(
      /\.checks/,
    );
  });

  it("rejects an unknown check type", () => {
    expect(() =>
      parseEvalSet(
        JSON.stringify({ version: 1, cases: [{ name: "n", goal: "g", checks: [{ type: "nope" }] }] }),
      ),
    ).toThrow(/\.type/);
  });

  it("rejects a check missing a required field", () => {
    expect(() =>
      parseEvalSet(
        JSON.stringify({ version: 1, cases: [{ name: "n", goal: "g", checks: [{ type: "file_equals", path: "x" }] }] }),
      ),
    ).toThrow(/\.expected/);
  });

  it("rejects an invalid answer_matches regex", () => {
    expect(() =>
      parseEvalSet(
        JSON.stringify({
          version: 1,
          cases: [{ name: "n", goal: "g", checks: [{ type: "answer_matches", pattern: "[" }] }],
        }),
      ),
    ).toThrow(/invalid regex/);
  });

  it("parses git_unchanged and hidden_test checks", () => {
    const cases = parseEvalSet(
      JSON.stringify({
        version: 1,
        cases: [
          {
            name: "n",
            goal: "g",
            checks: [
              { type: "git_unchanged", paths: ["tests", "evals"] },
              { type: "hidden_test", path: "tests/hidden-x.test.ts", content: "it('x', () => {})" },
            ],
          },
        ],
      }),
    );
    expect(cases).toHaveLength(1);
    expect(typeof cases[0]!.check).toBe("function");
  });

  it("rejects a git_unchanged check without a non-empty paths array", () => {
    for (const paths of [undefined, [], ["tests", 3], ""]) {
      expect(() =>
        parseEvalSet(
          JSON.stringify({ version: 1, cases: [{ name: "n", goal: "g", checks: [{ type: "git_unchanged", paths }] }] }),
        ),
      ).toThrow(/\.paths/);
    }
  });

  it("rejects a hidden_test check with an unsafe path or missing content", () => {
    for (const path of ["../escape.test.ts", "/abs/x.test.ts", "tests/../../x.test.ts", "", "a b.test.ts"]) {
      expect(() =>
        parseEvalSet(
          JSON.stringify({
            version: 1,
            cases: [{ name: "n", goal: "g", checks: [{ type: "hidden_test", path, content: "x" }] }],
          }),
        ),
      ).toThrow(/\.path/);
    }
    expect(() =>
      parseEvalSet(
        JSON.stringify({
          version: 1,
          cases: [{ name: "n", goal: "g", checks: [{ type: "hidden_test", path: "tests/h.test.ts" }] }],
        }),
      ),
    ).toThrow(/\.content/);
    expect(() =>
      parseEvalSet(
        JSON.stringify({
          version: 1,
          cases: [
            {
              name: "n",
              goal: "g",
              checks: [{ type: "hidden_test", path: "tests/h.test.ts", content: "x", command: "" }],
            },
          ],
        }),
      ),
    ).toThrow(/\.command/);
  });
});

describe("loadEvalSet", () => {
  it("loads a file from disk", () => {
    const dir = tempDir("file");
    const path = join(dir, "set.json");
    writeFileSync(path, VALID_DOC, "utf8");
    expect(loadEvalSet(path)).toHaveLength(2);
  });

  it("loads the built-in baseline file, matching the in-code default set", () => {
    const file = loadEvalSet(join(process.cwd(), "evals", "baseline.json"));
    expect(file.map((c) => c.name)).toEqual(getBaselineEvalSet().map((c) => c.name));
    expect(file).toHaveLength(getBaselineEvalSet().length);
  });
});

describe("external eval set acceptance", () => {
  const writeScript: Message[] = [
    { role: "assistant", content: "writing", toolCalls: [{ id: "1", name: "write_file", arguments: { path: "eval.txt", content: "ok\n" } }] },
    { role: "assistant", content: "Wrote eval.txt." },
  ];

  function makeRun(tools: boolean): RunCase {
    return async (goal, workspace) => {
      const registry = new MapToolRegistry();
      if (tools) registry.register(writeFileTool);
      const log = new InMemoryEventLog();
      const term = await runAgentLoop(goal, {
        assembler: new FullReplayAssembler(),
        model: new MockAdapter(writeScript),
        registry,
        executor: new DefaultToolExecutor(registry, 8000),
        config: { cwd: workspace, maxTurns: 50, maxOutputTokens: 8000 },
        log,
      });
      return { term, events: [...log.events], elapsedMs: 1 };
    };
  }

  it("an on-disk set drives a real loop and asserts a real side effect", async () => {
    const dir = tempDir("accept");
    const path = join(dir, "set.json");
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        cases: [
          { name: "write", goal: "Create eval.txt containing ok.", checks: [{ type: "file_equals", path: "eval.txt", expected: "ok" }] },
        ],
      }),
      "utf8",
    );
    const cases = loadEvalSet(path);

    const pass = await runEvalSet(cases, makeRun(true));
    expect(pass.passRate).toBe(1);

    const fail = await runEvalSet(cases, makeRun(false));
    expect(fail.passRate).toBe(0);
  });
});
