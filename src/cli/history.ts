import type { CliArgs } from "./args.js";
import { formatHistory, historyRows, readHistory } from "../eval/history.js";

/** Default regression history index, relative to the working directory. */
export const DEFAULT_EVAL_HISTORY_PATH = ".auriga/eval-history.jsonl";

const USAGE = "Usage: auriga history [<history-file>] [--json]\n";

/**
 * `auriga history [file]`: trend table over the regression history index
 * (`.auriga/eval-history.jsonl` by default). Each row is one recorded run;
 * the verdict column judges it against the run before it on the same set,
 * with the run-to-run noise band when the runs were sampled (`--eval-runs`).
 */
export async function runHistoryCommand(args: CliArgs): Promise<void> {
  const words = args.goal.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const path = words[0] ?? DEFAULT_EVAL_HISTORY_PATH;
  let entries;
  try {
    entries = readHistory(path);
  } catch (err) {
    process.stderr.write(`history: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ path, sets: historyRows(entries) }, null, 2)}\n`);
    return;
  }
  if (entries.length === 0) {
    process.stdout.write(`no eval history at ${path}\n`);
    return;
  }
  process.stdout.write(formatHistory(historyRows(entries)));
}