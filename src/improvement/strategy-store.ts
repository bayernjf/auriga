import { existsSync, readFileSync } from "node:fs";
import { strategyFromJson, type ImprovementStrategy } from "./strategy.js";

/**
 * Load an improvement strategy from an external JSON file. A strategy file
 * lets `--improve` run against a different policy without editing source —
 * the practical entry point for L4 "change the strategy".
 */

export function loadStrategyFile(path: string): ImprovementStrategy {
  if (!existsSync(path)) {
    throw new Error(`strategy file not found: ${path}`);
  }
  return strategyFromJson(readFileSync(path, "utf8"));
}
