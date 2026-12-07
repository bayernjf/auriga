import type { DangerLevel, Permission, PermissionDecision, Tool, ToolCall, ToolContext } from "../types.js";
import { MAX_DANGER_LEVEL } from "../types.js";

/**
 * Default M4 policy (architecture §2.7): allow a tool iff its declared danger
 * level is <= the configured maximum. A tool that does not declare a level is
 * treated as D3 (fail-closed). zeus-driven decisions plug in behind the same
 * Permission interface later.
 */
export class DangerLevelPermission implements Permission {
  private maxLevel: DangerLevel;

  constructor(maxLevel: DangerLevel = MAX_DANGER_LEVEL) {
    this.maxLevel = maxLevel;
  }

  check(tool: Tool, _call: ToolCall, _ctx: ToolContext): PermissionDecision {
    const level = tool.dangerLevel ?? MAX_DANGER_LEVEL;
    if (level <= this.maxLevel) return { allowed: true };
    return {
      allowed: false,
      reason: `tool "${tool.name}" requires danger level ${level}, but the allowed maximum is ${this.maxLevel}`,
    };
  }

  /** The ceiling in force; a session may report it in its status line. */
  get ceiling(): DangerLevel {
    return this.maxLevel;
  }

  /**
   * Change the ceiling mid-session. The executor holds this object, so a live
   * `/danger` takes effect on the next call instead of needing a restart.
   */
  setMaxLevel(level: DangerLevel): void {
    this.maxLevel = level;
  }
}
