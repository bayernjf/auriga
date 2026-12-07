import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HookCommand, HookEventName, HookMatcher, HookSettings } from "./types.js";

const EVENTS: HookEventName[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Stop",
];

const EVENT_SET = new Set<string>(EVENTS);

export function defaultSettingsPath(home: string = homedir()): string {
  return join(home, ".auriga", "settings.json");
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function parseCommand(raw: unknown, where: string): HookCommand {
  if (!isRecord(raw)) throw new Error(`${where}: expected an object`);
  if (raw.type !== "command") throw new Error(`${where}.type: only "command" is supported`);
  if (typeof raw.command !== "string" || raw.command.trim() === "") {
    throw new Error(`${where}.command: expected a non-empty string`);
  }
  if (raw.timeout !== undefined) {
    if (typeof raw.timeout !== "number" || !Number.isFinite(raw.timeout) || raw.timeout <= 0) {
      throw new Error(`${where}.timeout: expected a positive number of seconds`);
    }
  }
  return {
    type: "command",
    command: raw.command,
    ...(raw.timeout !== undefined ? { timeout: raw.timeout } : {}),
  };
}

function parseMatcher(raw: unknown, where: string): HookMatcher {
  if (!isRecord(raw)) throw new Error(`${where}: expected an object`);
  if (raw.matcher !== undefined) {
    if (typeof raw.matcher !== "string") throw new Error(`${where}.matcher: expected a string`);
    try {
      new RegExp(raw.matcher);
    } catch (err) {
      throw new Error(`${where}.matcher: invalid regex (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  if (!Array.isArray(raw.hooks) || raw.hooks.length === 0) {
    throw new Error(`${where}.hooks: expected a non-empty array`);
  }
  return {
    ...(raw.matcher !== undefined ? { matcher: raw.matcher } : {}),
    hooks: raw.hooks.map((entry, i) => parseCommand(entry, `${where}.hooks[${i}]`)),
  };
}

/**
 * Parse `~/.auriga/settings.json`. Only the user-level file is read: a
 * repository-controlled settings file would let a clone execute commands.
 * Unknown top-level keys and unknown event names are ignored so the file can
 * carry future host settings without breaking an older auriga.
 */
export function parseHookSettings(text: string, where = "settings"): HookSettings {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where}: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isRecord(data)) throw new Error(`${where}: expected an object`);
  if (data.hooks === undefined) return {};
  if (!isRecord(data.hooks)) throw new Error(`${where}.hooks: expected an object`);

  const hooks: HookSettings = {};
  for (const [name, value] of Object.entries(data.hooks)) {
    if (!EVENT_SET.has(name)) continue;
    if (!Array.isArray(value)) throw new Error(`${where}.hooks.${name}: expected an array`);
    hooks[name as HookEventName] = value.map((entry, i) => parseMatcher(entry, `${where}.hooks.${name}[${i}]`));
  }
  return hooks;
}

/** Load the user-level settings file; a missing file is an empty config. */
export function loadHookSettings(path: string = defaultSettingsPath()): HookSettings {
  if (!existsSync(path)) return {};
  return parseHookSettings(readFileSync(path, "utf8"), `settings ${path}`);
}
