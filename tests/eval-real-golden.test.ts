import { describe, expect, it } from "vitest";
import { runRealGoldenCheck } from "../src/eval/golden.js";
import { loadRealCaseSpecs } from "../src/eval/real.js";

const specs = loadRealCaseSpecs("evals/real", process.cwd());

describe("real eval golden PASS gate", () => {
  for (const spec of specs) {
    it(`${spec.name}: applying the golden commit's allowed diff passes the hidden test`, () => {
      const result = runRealGoldenCheck(spec, process.cwd());
      expect(result, result.detail ?? "").toEqual({ passed: true });
    }, 180_000);
  }
});
