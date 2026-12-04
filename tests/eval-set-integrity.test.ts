import { describe, expect, it } from "vitest";
import { loadEvalSet } from "../src/eval/load.js";
import { runEvalSet } from "../src/eval/runner.js";

const term = { reason: "completed" as const, turns: 1, lastOutput: "" };

// A case that passes without the agent doing anything is not a measurement, it
// is a rubber stamp. Every real-repo case must reject a no-op run.
const SETS = ["./evals/auriga-hard.json", "./evals/auriga-ambiguous.json", "./evals/auriga-scale.json"];

describe("real-repo eval sets are not free passes", () => {
  for (const path of SETS) {
    it(`a no-op agent fails every case in ${path}`, async () => {
      const cases = loadEvalSet(path);
      expect(cases.length).toBeGreaterThan(0);

      const summary = await runEvalSet(
        cases,
        async () => ({ term, events: [], elapsedMs: 1 }),
        { repo: { path: process.cwd(), linkDirs: ["node_modules"] } },
      );

      expect(summary.results.map((r) => r.passed)).toEqual(cases.map(() => false));
    }, 180_000);
  }
});
