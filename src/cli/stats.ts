import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { CliArgs } from "./args.js";
import { cwdKey, sessionRoot } from "../host/session/store.js";
import type { LogEvent } from "../log/events.js";
import {
  addEvent,
  beginSession,
  buildReport,
  createAccumulator,
  endSession,
  formatStats,
  type StatsAccumulator,
  type StatsReport,
} from "../stats/aggregate.js";

export interface StatsScanOptions {
  /** Root of the session tree; defaults to `~/.auriga/sessions`. */
  root?: string;
  /** Only sessions of this workspace (its cwdKey directory). */
  cwd?: string;
  /** `7d` / `24h` / `30m` / `YYYY-MM-DD`; sessions older than this are skipped. */
  since?: string;
  /** Clock override for tests. */
  now?: number;
  home?: string;
}

/** Parse `--since` into a cutoff timestamp; throws a usage error message on bad input. */
export function parseSince(value: string, now: number = Date.now()): number {
  const duration = /^(\d+)([dhm])$/.exec(value);
  if (duration) {
    const amount = Number(duration[1]);
    const unit = duration[2];
    const ms = unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000;
    return now - amount * ms;
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (date) {
    const year = Number(date[1]);
    const month = Number(date[2]);
    const day = Number(date[3]);
    const parsed = new Date(year, month - 1, day);
    if (
      parsed.getFullYear() === year &&
      parsed.getMonth() === month - 1 &&
      parsed.getDate() === day
    ) {
      return parsed.getTime();
    }
  }
  throw new Error(`--since: expected a duration like 7d / 24h / 30m or a date YYYY-MM-DD (got "${value}")`);
}

function jsonlFilesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => join(dir, entry.name))
    .sort();
}

async function scanFile(path: string, acc: StatsAccumulator): Promise<void> {
  beginSession(acc);
  const stream = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        addEvent(acc, JSON.parse(trimmed) as LogEvent);
      } catch {
        acc.badLines += 1;
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  endSession(acc);
}

/** Stream every selected session file into one report; never replays the log. */
export async function collectStats(options: StatsScanOptions = {}): Promise<StatsReport> {
  const root = options.root ?? sessionRoot(options.home ?? homedir());
  const cutoff = options.since !== undefined ? parseSince(options.since, options.now ?? Date.now()) : undefined;
  const acc = createAccumulator();

  let dirs: string[];
  if (options.cwd !== undefined) {
    dirs = [join(root, cwdKey(resolve(options.cwd)))];
  } else if (existsSync(root)) {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(root, entry.name))
      .sort();
  } else {
    dirs = [];
  }

  for (const dir of dirs) {
    for (const file of jsonlFilesIn(dir)) {
      if (cutoff !== undefined) {
        try {
          if (statSync(file).mtimeMs < cutoff) continue;
        } catch {
          continue;
        }
      }
      await scanFile(file, acc);
    }
  }
  return buildReport(acc);
}

/** CLI entry for `auriga stats`; prints the table or JSON and sets the exit code. */
export async function runStatsCommand(args: CliArgs): Promise<void> {
  let report: StatsReport;
  try {
    report = await collectStats({
      ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
      ...(args.since !== undefined ? { since: args.since } : {}),
    });
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
    return;
  }
  if (report.sessions === 0 && !args.json) {
    process.stdout.write("no sessions\n");
    return;
  }
  process.stdout.write(args.json ? `${JSON.stringify(report, null, 2)}\n` : formatStats(report));
}