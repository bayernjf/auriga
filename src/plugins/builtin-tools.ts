import type { Plugin } from "../plugin/types.js";
import { readDirTool } from "../tools/builtin/read-dir.js";
import { readFileTool } from "../tools/builtin/read-file.js";
import { writeFileTool } from "../tools/builtin/write-file.js";
import { runShellTool } from "../tools/builtin/run-shell.js";

/**
 * Built-in tools register through the same PluginHost.registerTool path as
 * any future plugin (ADR-0005 — no second mechanism for built-ins).
 */
export const builtinToolsPlugin: Plugin = {
  name: "builtin-tools",
  version: "0.1.0",
  register(host) {
    host.registerTool(readDirTool);
    host.registerTool(readFileTool);
    host.registerTool(writeFileTool);
    host.registerTool(runShellTool);
  },
};
