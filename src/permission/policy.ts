import type {
  DangerLevel,
  Permission,
  PermissionDecision,
  Tool,
  ToolCall,
  ToolContext,
} from "../types.js";

/**
 * Declarative permission policy — a rule list evaluated before the existing
 * danger-level chain.
 *
 * Two things this is NOT, stated up front because conflating them is the usual
 * failure:
 *
 * - It is not a sandbox. A rule can refuse to run `run_shell`; it cannot stop a
 *   tool that already ran from touching the filesystem. Process isolation is a
 *   separate work unit (`skill/plugin.ts`).
 * - It does not replace `DangerLevelPermission` or the interactive asker. A
 *   policy `allow` means the policy layer raises no objection, and the call
 *   still goes through the danger-level check and any asker behind it.
 *
 * Ordering is deny-first: one matching deny is final, even if a later broader
 * rule would allow. A policy that could be talked around by rule order would be
 * a policy nobody can reason about.
 */

export type PolicyAction = "allow" | "deny";

export interface PolicyRule {
  /** Exact tool name, or "*" for every tool. */
  tool: string;
  action: PolicyAction;
  /**
   * Only applies when the call's `path` argument starts with this prefix.
   * A rule with a path prefix cannot match a call that has no `path` argument.
   */
  pathPrefix?: string;
  /** Only applies when the tool's declared danger level is at most this. */
  maxDangerLevel?: DangerLevel;
  /** Shown to the caller when this rule denies. */
  reason?: string;
}

export interface PolicySpec {
  rules: PolicyRule[];
  /**
   * What to do when no rule matches and there is no fallback permission.
   * Defaults to deny: an unmatched call is exactly the case a policy exists to
   * decide, so it must not silently pass.
   */
  unmatched?: "deny" | "ask";
}

/** The level a tool without a declaration is treated as (fail-closed). */
const DEFAULT_DANGER_LEVEL: DangerLevel = 3;

function pathArgument(call: ToolCall): string | undefined {
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const path = (args as Record<string, unknown>)["path"];
  return typeof path === "string" ? path : undefined;
}

function ruleMatches(rule: PolicyRule, tool: Tool, call: ToolCall): boolean {
  if (rule.tool !== "*" && rule.tool !== tool.name) return false;
  if (rule.pathPrefix !== undefined) {
    const path = pathArgument(call);
    if (path === undefined) return false;
    if (!path.startsWith(rule.pathPrefix)) return false;
  }
  if (rule.maxDangerLevel !== undefined) {
    const level = tool.dangerLevel ?? DEFAULT_DANGER_LEVEL;
    if (level > rule.maxDangerLevel) return false;
  }
  return true;
}

export class PolicyPermission implements Permission {
  constructor(
    private readonly spec: PolicySpec,
    /**
     * The chain this policy sits in front of. Absent means the policy alone
     * decides: an unmatched call is denied rather than falling through to
     * nothing.
     */
    private readonly fallback?: Permission,
  ) {}

  async check(tool: Tool, call: ToolCall, ctx: ToolContext): Promise<PermissionDecision> {
    let policyAllows = false;
    let allowReason: string | undefined;

    for (const rule of this.spec.rules) {
      if (!ruleMatches(rule, tool, call)) continue;
      if (rule.action === "deny") {
        // Deny-first: the first matching deny is final.
        return {
          allowed: false,
          reason: rule.reason ?? `denied by policy rule for "${rule.tool}"`,
        };
      }
      policyAllows = true;
      allowReason = rule.reason;
    }

    if (policyAllows) {
      // A policy allow only clears the policy layer; the rest of the chain
      // still decides. With no chain there is nothing left to consult.
      if (!this.fallback) return { allowed: true, ...(allowReason !== undefined ? { reason: allowReason } : {}) };
      return this.fallback.check(tool, call, ctx);
    }

    if (this.fallback) return this.fallback.check(tool, call, ctx);

    return {
      allowed: false,
      reason:
        this.spec.unmatched === "ask"
          ? `no policy rule matches "${tool.name}"; ask the person at the keyboard`
          : `no policy rule matches "${tool.name}"`,
    };
  }
}
