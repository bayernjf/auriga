import type { Plugin } from "../plugin/types.js";
import { editFileTool } from "../tools/builtin/edit-file.js";
import { httpFetchTool } from "../tools/builtin/http-fetch.js";
import { querySqliteTool } from "../tools/builtin/query-sqlite.js";
import { readCsvTool } from "../tools/builtin/read-csv.js";
import { readDirTool } from "../tools/builtin/read-dir.js";
import { readDocxTool } from "../tools/builtin/read-docx.js";
import { readFileTool } from "../tools/builtin/read-file.js";
import { readPdfTool } from "../tools/builtin/read-pdf.js";
import { readPptxTool } from "../tools/builtin/read-pptx.js";
import { readXlsxTool } from "../tools/builtin/read-xlsx.js";
import { searchFilesTool } from "../tools/builtin/search-files.js";
import { writeFileTool } from "../tools/builtin/write-file.js";
import { runShellTool } from "../tools/builtin/run-shell.js";

/**
 * Built-in tools register through the same PluginHost.registerTool path as
 * any future plugin (ADR-0005 — no second mechanism for built-ins).
 */
export const builtinToolsPlugin: Plugin = {
  name: "builtin-tools",
  version: "0.2.0",
  register(host) {
    host.registerTool(readDirTool);
    host.registerTool(readFileTool);
    host.registerTool(searchFilesTool);
    host.registerTool(readCsvTool);
    host.registerTool(querySqliteTool);
    host.registerTool(readXlsxTool);
    host.registerTool(readPdfTool);
    host.registerTool(readDocxTool);
    host.registerTool(readPptxTool);
    host.registerTool(httpFetchTool);
    host.registerTool(writeFileTool);
    host.registerTool(editFileTool);
    host.registerTool(runShellTool);
  },
};
