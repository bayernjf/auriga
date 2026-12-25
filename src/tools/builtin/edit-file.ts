import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";

/** Occurrences of `old` in `text`, counted without building a regex from it. */
export function countOccurrences(text: string, old: string): number {
  let count = 0;
  let at = text.indexOf(old);
  while (at !== -1) {
    count += 1;
    at = text.indexOf(old, at + old.length);
  }
  return count;
}

/** Physical lines, so a trailing newline does not read as one extra line. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  const parts = text.split("\n");
  return text.endsWith("\n") ? parts.length - 1 : parts.length;
}

/**
 * Exact-string replacement, the small-edit counterpart to `write_file`.
 *
 * `old_string` must identify one place: a single occurrence, or `replace_all`
 * when the caller means every one. Ambiguity fails instead of guessing — a model
 * that edits the wrong `return null` is worse than one that has to read again.
 * The replacement is done by slicing, not `String.replace`, so `$&` and friends
 * in the new text stay literal.
 */
export const editFileTool: Tool = {
  name: "edit_file",
  description:
    "Replace an exact string in a file inside the working directory. old_string must occur exactly once " +
    "unless replace_all is true. Prefer this over rewriting the whole file with write_file.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the working directory." },
      old_string: { type: "string", description: "Exact text to replace; include surrounding context to make it unique." },
      new_string: { type: "string", description: "Replacement text." },
      replace_all: { type: "boolean", description: "Replace every occurrence instead of requiring a unique one." },
    },
    required: ["path", "old_string", "new_string"],
  },
  dangerLevel: 1,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { path, old_string, new_string, replace_all } = input as {
      path?: unknown;
      old_string?: unknown;
      new_string?: unknown;
      replace_all?: unknown;
    };
    if (typeof path !== "string" || typeof old_string !== "string" || typeof new_string !== "string") {
      return { ok: false, output: "", truncated: false, error: "path, old_string and new_string must be strings" };
    }
    if (replace_all !== undefined && typeof replace_all !== "boolean") {
      return { ok: false, output: "", truncated: false, error: "replace_all must be a boolean" };
    }
    if (old_string === "") {
      return { ok: false, output: "", truncated: false, error: "old_string must not be empty" };
    }
    const abs = resolveWithinCwd(ctx.cwd, path);
    if (!abs) {
      return { ok: false, output: "", truncated: false, error: `path outside cwd: ${path}` };
    }
    const backend = backendForContext(ctx);
    let content: string;
    try {
      content = await backend.read(abs, { encoding: "utf8" });
    } catch (e) {
      return { ok: false, output: "", truncated: false, error: (e as Error).message };
    }
    const count = countOccurrences(content, old_string);
    if (count === 0) {
      return { ok: false, output: "", truncated: false, error: `old_string not found in ${path}` };
    }
    if (count > 1 && replace_all !== true) {
      return {
        ok: false,
        output: "",
        truncated: false,
        error: `old_string appears ${count} times in ${path}; add surrounding context or pass replace_all: true`,
      };
    }
    const next =
      replace_all === true
        ? content.split(old_string).join(new_string)
        : content.slice(0, content.indexOf(old_string)) +
          new_string +
          content.slice(content.indexOf(old_string) + old_string.length);
    try {
      await backend.write(abs, next);
    } catch (e) {
      return { ok: false, output: "", truncated: false, error: (e as Error).message };
    }
    const before = lineCount(content);
    const after = lineCount(next);
    const times = replace_all === true ? count : 1;
    return {
      ok: true,
      output: `edited ${path}: ${times} occurrence(s) replaced (${before} → ${after} lines)`,
      truncated: false,
    };
  },
};
