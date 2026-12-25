import type { Message, Tool } from "../types.js";
import type { ContextAssembler, Session } from "../session.js";
import type { PlanController } from "./plan.js";

const PLAN_INSTRUCTIONS = `You are in PLAN MODE. The workspace is read-only: do not write/edit files and do not run shell commands. Read and search as needed, then call update_plan with a structured plan containing the goal, ordered steps, risks, verification commands, and allowed modification paths. Do not approve the plan yourself; a human must review it before execution.`;

/** Adds plan-mode instructions without changing the inner assembler or loop. */
export class PlanModeAssembler implements ContextAssembler {
  constructor(
    private readonly inner: ContextAssembler,
    private readonly controller: PlanController,
  ) {}
  async build(session: Session, tools: Tool[]): Promise<Message[]> {
    const messages = await this.inner.build(session, tools);
    if (this.controller.mode !== "plan" || messages[0]?.role !== "system") return messages;
    return messages.map((message, index) => index === 0
      ? { ...message, content: `${message.content}\n\n${PLAN_INSTRUCTIONS}` }
      : message);
  }
  takeUsage() {
    return this.inner.takeUsage?.();
  }
}
