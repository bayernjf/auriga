import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { HostEvent } from "./stream.js";
import { messageChunkFor, toolCallFor, toolCallUpdateFor } from "./acp/map.js";

/**
 * One host event as an ACP `session/update` payload. The ACP server and
 * `--output-format stream-json` share this, so a headless run and an editor
 * session encode the same stream (design §8.3).
 */
export function updateFor(
  event: HostEvent,
  cwd: string,
  previousText: Map<string, string>,
  contextWindowTokens?: number,
): Record<string, unknown> | undefined {
  switch (event.type) {
    case "text_delta":
      return messageChunkFor(event.text, event.messageId);
    case "tool_start":
      capturePreviousText(event.call.name, event.call.id, event.call.arguments.path, cwd, previousText);
      return { sessionUpdate: "tool_call", ...toolCallFor(event.call, cwd) };
    case "tool_end":
      return {
        sessionUpdate: "tool_call_update",
        ...toolCallUpdateFor(event.call, event.result, {
          cwd,
          ...(previousText.has(event.call.id) ? { previousText: previousText.get(event.call.id) } : {}),
        }),
      };
    case "usage":
      // `usage_update` carries the window size, so it is only sent when the
      // model config declared one; `used` is what the latest call reported.
      if (contextWindowTokens === undefined) return undefined;
      return {
        sessionUpdate: "usage_update",
        used: event.usage.totalTokens,
        size: contextWindowTokens,
      };
    // `stopped` belongs to the prompt response, not to the update stream.
    default:
      return undefined;
  }
}

/**
 * A diff needs the file as it was before the write, and by the time the tool
 * settles the file is already new. Read it while the call starts.
 */
function capturePreviousText(
  name: string,
  callId: string,
  path: unknown,
  cwd: string,
  previousText: Map<string, string>,
): void {
  if (name !== "write_file" || typeof path !== "string") return;
  const file = resolve(cwd, path);
  try {
    previousText.set(callId, existsSync(file) ? readFileSync(file, "utf8") : "");
  } catch {
    previousText.set(callId, "");
  }
}
