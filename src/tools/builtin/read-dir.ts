import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";
import { backendForContext } from "../../execution/index.js";

export const readDirTool: Tool = {
  name: "read_dir",
  description: "List files and subdirectories inside the working directory.",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Directory path relative to the working directory. Defaults to .",
      },
    },
    required: [],
  },
  dangerLevel: 0,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { path = "." } = input as { path?: unknown };
    if (typeof path !== "string") {
      return { ok: false, output: "", truncated: false, error: "path must be a string" };
    }
    const abs = resolveWithinCwd(ctx.cwd, path);
    if (!abs) {
      return { ok: false, output: "", truncated: false, error: `path outside cwd: ${path}` };
    }
    try {
      const entries = await backendForContext(ctx).readDir(abs);
      return { ok: true, output: entries.map((entry) => entry.name).sort().join("\n"), truncated: false };
    } catch (e) {
      return { ok: false, output: "", truncated: false, error: (e as Error).message };
    }
  },
};
