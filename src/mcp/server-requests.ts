import type {
  JsonRpcId,
  McpNotification,
  McpResponse,
  McpServerRequest,
  McpServerRequestHandler,
} from "./types.js";
import { respondToServerRequest } from "./respond.js";

/**
 * Coordinates server-initiated requests in one transport. A server can cancel
 * a long-running request with `notifications/cancelled`; the handler receives
 * an AbortSignal and any late result is suppressed instead of being sent back.
 */
export class McpServerRequestTracker {
  private readonly pending = new Map<JsonRpcId, AbortController>();
  private readonly getHandler: () => McpServerRequestHandler | undefined;

  constructor(getHandler: () => McpServerRequestHandler | undefined) {
    this.getHandler = getHandler;
  }

  track(request: McpServerRequest, send: (response: McpResponse) => void): void {
    const controller = new AbortController();
    if (this.pending.has(request.id)) {
      // JSON-RPC ids are unique while in flight; a reused id supersedes the old request.
      this.pending.get(request.id)?.abort("server request id reused");
    }
    this.pending.set(request.id, controller);
    void respondToServerRequest(this.getHandler(), request, { signal: controller.signal }).then(
      (response) => {
        if (this.pending.get(request.id) === controller) this.pending.delete(request.id);
        if (controller.signal.aborted) return;
        send(response);
      },
    );
  }

  cancel(requestId: JsonRpcId, reason: string): boolean {
    const controller = this.pending.get(requestId);
    if (!controller) return false;
    this.pending.delete(requestId);
    controller.abort(reason);
    return true;
  }

  /** Handle a peer cancellation notification; unrelated notifications are ignored. */
  cancelFromNotification(notification: McpNotification): boolean {
    if (notification.method !== "notifications/cancelled") return false;
    const params = notification.params as { requestId?: unknown; reason?: unknown } | undefined;
    const requestId = params?.requestId;
    if (typeof requestId !== "number" && typeof requestId !== "string") return false;
    const reason =
      typeof params?.reason === "string" && params.reason.length > 0
        ? params.reason
        : "request cancelled by server";
    return this.cancel(requestId, reason);
  }

  abortAll(reason: string): void {
    const controllers = [...this.pending.values()];
    this.pending.clear();
    for (const controller of controllers) controller.abort(reason);
  }
}
