import { readFile } from "node:fs/promises";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";

export const readFileTool: Tool = {
  name: "read_file",
  description: "Read a text file inside the working directory.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the working directory." },
    },
    required: ["path"],
  },
  dangerLevel: 0,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { path } = input as { path?: unknown };
    if (typeof path !== "string") {
      return { ok: false, output: "", truncated: false, error: "path must be a string" };
    }
    const abs = resolveWithinCwd(ctx.cwd, path);
    if (!abs) {
      return { ok: false, output: "", truncated: false, error: `path outside cwd: ${path}` };
    }
    try {
      const content = await readFile(abs, "utf8");
      return { ok: true, output: content, truncated: false };
    } catch (e) {
      return { ok: false, output: "", truncated: false, error: (e as Error).message };
    }
  },
};
