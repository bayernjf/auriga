import type { AgentContext } from "@agentclientprotocol/sdk";
import type { PermissionOption } from "@agentclientprotocol/sdk";
import { DangerLevelPermission } from "../../permission/danger-level.js";
import type { Permission, PermissionDecision, Tool, ToolCall, ToolContext } from "../../types.js";
import { toolKindFor, toolTitleFor } from "./map.js";

/**
 * The editor is the approval surface. The danger-level policy decides what may
 * run without asking; everything above it is put to the client as
 * `session/request_permission`, and anything but an explicit allow is a deny.
 */
export class ClientPermission implements Permission {
  private readonly alwaysAllow = new Set<string>();
  private readonly alwaysReject = new Set<string>();

  constructor(
    private readonly client: AgentContext,
    private readonly sessionId: string,
    private readonly base: Permission = new DangerLevelPermission(0),
  ) {}

  async check(tool: Tool, call: ToolCall, ctx: ToolContext): Promise<PermissionDecision> {
    const policy = await this.base.check(tool, call, ctx);
    if (policy.allowed) return policy;

    if (this.alwaysReject.has(call.name)) {
      return { allowed: false, reason: `tool "${call.name}" was rejected for this session` };
    }
    if (this.alwaysAllow.has(call.name)) {
      return { allowed: true };
    }

    let outcome: { outcome: string; optionId?: string };
    try {
      const response = await this.client.request(
        "session/request_permission",
        {
          sessionId: this.sessionId,
          toolCall: {
            toolCallId: call.id,
            title: toolTitleFor(call),
            kind: toolKindFor(call.name),
            status: "pending",
            rawInput: call.arguments,
          },
          options: optionsFor(call.name),
        },
        // A cancelled turn cancels the question too; the client answers with
        // the `cancelled` outcome, which is a deny.
        ctx.signal ? { cancellationSignal: ctx.signal } : {},
      );
      outcome = response.outcome;
    } catch (err) {
      // A client that does not implement the method, a JSON-RPC error, or a
      // connection that went away: all of them mean "not approved".
      return {
        allowed: false,
        reason: `the client did not approve "${call.name}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (outcome.outcome === "cancelled") {
      return { allowed: false, reason: `tool "${call.name}" was not approved: the turn was cancelled` };
    }
    switch (outcome.optionId) {
      case "allow_once":
        return { allowed: true };
      case "allow_always":
        this.alwaysAllow.add(call.name);
        return { allowed: true };
      case "reject_always":
        this.alwaysReject.add(call.name);
        return { allowed: false, reason: `tool "${call.name}" was rejected for this session` };
      case "reject_once":
        return { allowed: false, reason: `tool "${call.name}" was rejected by the client` };
      default:
        // An option auriga did not offer cannot be trusted to mean "allow".
        return {
          allowed: false,
          reason: `tool "${call.name}" was not approved: unknown permission option "${outcome.optionId ?? ""}"`,
        };
    }
  }
}

function optionsFor(toolName: string): PermissionOption[] {
  return [
    { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
    {
      optionId: "allow_always",
      kind: "allow_always",
      name: `Allow ${toolName} for the rest of this session`,
    },
    { optionId: "reject_once", kind: "reject_once", name: "Reject once" },
    {
      optionId: "reject_always",
      kind: "reject_always",
      name: `Reject ${toolName} for the rest of this session`,
    },
  ];
}
