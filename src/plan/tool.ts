import type { Tool, ToolContext, ToolResult } from "../types.js";
import { PlanController, validatePlanDraft } from "./plan.js";

export function updatePlanTool(controller: PlanController): Tool {
  return {
    name: "update_plan",
    description:
      "Create or replace the current draft plan. Plan mode is read-only: use this tool to record the goal, ordered steps, risks, verification commands, and allowed modification paths. Approval is a human action.",
    inputSchema: {
      type: "object",
      properties: {
        plan: {
          type: "object",
          properties: {
            goal: { type: "string" },
            steps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  detail: { type: "string" },
                  allowedPaths: { type: "array", items: { type: "string" } },
                  verification: { type: "array", items: { type: "string" } },
                },
                required: ["title"],
              },
            },
            risks: { type: "array", items: { type: "string" } },
            verificationCommands: { type: "array", items: { type: "string" } },
            allowedPaths: { type: "array", items: { type: "string" } },
          },
          required: ["goal", "steps"],
        },
      },
      required: ["plan"],
    },
    dangerLevel: 0,
    requiresPlanMode: true,
    async execute(input, ctx: ToolContext): Promise<ToolResult> {
      if (ctx.planMode !== true) {
        return { ok: false, output: "", truncated: false, error: "update_plan is only available in plan mode (plan mode is off now; implement directly with file/shell tools instead of calling update_plan)" };
      }
      const value = input as { plan?: unknown };
      try {
        const draft = validatePlanDraft(value.plan);
        const plan = await controller.update(draft);
        return {
          ok: true,
          output: `saved draft plan ${plan.id} with ${plan.steps.length} step(s); waiting for human approval`,
          truncated: false,
        };
      } catch (error) {
        return { ok: false, output: "", truncated: false, error: (error as Error).message };
      }
    },
  };
}
