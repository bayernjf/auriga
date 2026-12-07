/**
 * A permission ceiling that can be raised per call, by the person at the
 * keyboard, instead of per process by a restart.
 *
 * The level policy stays in `DangerLevelPermission`: this wrapper only turns a
 * denial into a question. Without an asker — a pipe, `--print`, an editor — the
 * denial stands, so nothing becomes reachable just because the UI changed.
 */

import type {
  DangerLevel,
  Permission,
  PermissionDecision,
  Tool,
  ToolCall,
  ToolContext,
} from "../types.js";
import { DangerLevelPermission } from "./danger-level.js";

export type Answer = "yes" | "no" | "always";

export interface PermissionQuestion {
  tool: Tool;
  call: ToolCall;
  /** Why the level policy said no, verbatim. */
  reason: string;
}

/** Ask the person; resolves to their decision. */
export type Asker = (question: PermissionQuestion) => Promise<Answer>;

export class InteractivePermission implements Permission {
  private asker: Asker | undefined;
  /** Tools allowed for the rest of this session; in memory only, by design. */
  private readonly always = new Set<string>();

  constructor(readonly levels: DangerLevelPermission) {}

  get ceiling(): DangerLevel {
    return this.levels.ceiling;
  }

  setMaxLevel(level: DangerLevel): void {
    this.levels.setMaxLevel(level);
  }

  /** Absent means "fail closed": the level denial is final. */
  setAsker(asker: Asker | undefined): void {
    this.asker = asker;
  }

  /** Tools the session has already answered "always" for, for `/status`. */
  get alwaysAllowed(): readonly string[] {
    return [...this.always];
  }

  async check(tool: Tool, call: ToolCall, ctx: ToolContext): Promise<PermissionDecision> {
    const decision = await this.levels.check(tool, call, ctx);
    if (decision.allowed) return decision;
    if (this.always.has(tool.name)) return { allowed: true };
    if (!this.asker) return decision;

    const answer = await this.asker({ tool, call, reason: decision.reason ?? "denied" });
    if (answer === "yes") return { allowed: true };
    if (answer === "always") {
      this.always.add(tool.name);
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `${decision.reason ?? "denied"} (declined by user)`,
    };
  }
}
