import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Tool, ToolContext, ToolResult } from "../../types.js";
import { resolveWithinCwd } from "../path.js";

export const writeFileTool: Tool = {
  name: "write_file",
  description: "Write content to a file inside the working directory, creating parent directories.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the working directory." },
      content: { type: "string", description: "Full file content to write." },
    },
    required: ["path", "content"],
  },
  dangerLevel: 1,
  async execute(input, ctx: ToolContext): Promise<ToolResult> {
    const { path, content } = input as { path?: unknown; content?: unknown };
    if (typeof path !== "string" || typeof content !== "string") {
      return { ok: false, output: "", truncated: false, error: "path and content must be strings" };
    }
    const abs = resolveWithinCwd(ctx.cwd, path);
    if (!abs) {
      return { ok: false, output: "", truncated: false, error: `path outside cwd: ${path}` };
    }
    try {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, content, "utf8");
      return { ok: true, output: `wrote ${Buffer.byteLength(content)} bytes to ${path}`, truncated: false };
    } catch (e) {
      return { ok: false, output: "", truncated: false, error: (e as Error).message };
    }
  },
};
