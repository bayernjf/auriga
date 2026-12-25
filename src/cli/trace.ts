import { readFileSync } from "node:fs";
import type { CliArgs } from "./args.js";
import { resolveSessionTarget } from "./session-target.js";
import { buildTrace, formatTrace } from "../trace/trace.js";
import type { TraceCorruptLine, TraceRecord } from "../trace/trace.js";
import type { LogEvent } from "../log/events.js";

const USAGE = 'Usage: auriga trace <session-id | "last" | path> [--json]\n';

/** Parse a log file into trace records; lines that do not parse become `corrupt` instead of failing the trace. */
export function readTraceLog(path: string): { records: TraceRecord[]; corrupt: TraceCorruptLine[] } {
  const lines = readFileSync(path, "utf8").split("\n");
  const records: TraceRecord[] = [];
  const corrupt: TraceCorruptLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== "string") {
        corrupt.push({ line: i + 1, error: "not a log event object" });
        continue;
      }
      records.push({ line: i + 1, event: parsed as LogEvent });
    } catch (err) {
      corrupt.push({ line: i + 1, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { records, corrupt };
}

/** `auriga trace <session>`: timeline + first problem, as text or `--json`. */
export async function runTraceCommand(args: CliArgs): Promise<void> {
  const target = args.goal.trim();
  if (!target || /\s/.test(target)) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  let path: string;
  try {
    path = resolveSessionTarget(target, { cwd: args.cwd ?? process.cwd() }).path;
  } catch (err) {
    process.stderr.write(`trace: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  let parsed: { records: TraceRecord[]; corrupt: TraceCorruptLine[] };
  try {
    parsed = readTraceLog(path);
  } catch (err) {
    process.stderr.write(`trace: cannot read ${path}: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  const report = buildTrace(path, parsed.records, parsed.corrupt);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatTrace(report));
  }
}