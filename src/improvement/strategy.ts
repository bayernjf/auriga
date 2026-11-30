import type { FailureCategory } from "../analysis/failure.js";

/**
 * L4 "change the strategy" foundation: the improvement strategy — which
 * directive to propose for each failure category — is a first-class, injectable
 * value instead of a hard-coded table. Making it serialisable lets a strategy
 * be loaded, compared and (later) versioned, which is what "changing the
 * evaluation/improvement strategy" requires (rsi.md five layers, layer 4).
 */

export interface ImprovementDirective {
  summary: string;
  patch: string;
}

export interface ImprovementStrategy {
  name: string;
  /** Directives by failure category; uncovered categories fall back to `unknown`. */
  directives: Partial<Record<FailureCategory, ImprovementDirective>>;
}

export const EMPTY_DIRECTIVE: ImprovementDirective = { summary: "", patch: "" };

const FAILURE_CATEGORIES: readonly FailureCategory[] = [
  "success",
  "tool_missing",
  "permission",
  "context_lost",
  "model_capability",
  "prompt_insufficient",
  "unknown",
];

export const DEFAULT_IMPROVEMENT_STRATEGY: ImprovementStrategy = {
  name: "default",
  directives: {
    success: { summary: "no change", patch: "" },
    tool_missing: {
      summary: "ground the model in the available tool set",
      patch: "Before calling a tool, confirm it exists in the available tool list; never invent tool names.",
    },
    permission: {
      summary: "prefer allowed tools",
      patch: "Prefer tools that are allowed; do not attempt blocked operations.",
    },
    context_lost: {
      summary: "keep outputs compact and summarize early",
      patch: "Keep outputs short and prefer concise edits so the context window is not exhausted.",
    },
    model_capability: {
      summary: "recover from non-progress",
      patch: "If the same state repeats, stop and state what is blocking progress instead of retrying.",
    },
    prompt_insufficient: {
      summary: "clarify the goal",
      patch: "Restate the goal and its acceptance criteria before acting.",
    },
    unknown: { summary: "inspect before changing", patch: "" },
  },
};

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isString(x: unknown): x is string {
  return typeof x === "string";
}

function parseDirective(value: unknown, where: string): ImprovementDirective {
  if (!isRecord(value)) throw new Error(`${where}: expected an object`);
  if (!isString(value.summary)) throw new Error(`${where}.summary: expected a string`);
  if (!isString(value.patch)) throw new Error(`${where}.patch: expected a string`);
  return { summary: value.summary, patch: value.patch };
}

/** Serialise a strategy for external loading/comparison. */
export function strategyToJson(strategy: ImprovementStrategy): string {
  return JSON.stringify({ name: strategy.name, directives: strategy.directives }, null, 2);
}

/** Parse a strategy document, failing on any malformed part. */
export function strategyFromJson(text: string): ImprovementStrategy {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`strategy is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(data)) throw new Error("strategy: expected an object");
  if (!isString(data.name) || data.name.length === 0) {
    throw new Error("strategy.name: expected a non-empty string");
  }
  if (!isRecord(data.directives)) throw new Error("strategy.directives: expected an object");

  const directives: ImprovementStrategy["directives"] = {};
  for (const [key, value] of Object.entries(data.directives)) {
    if (!FAILURE_CATEGORIES.includes(key as FailureCategory)) {
      throw new Error(`strategy.directives.${key}: unknown failure category`);
    }
    directives[key as FailureCategory] = parseDirective(value, `strategy.directives.${key}`);
  }
  return { name: data.name, directives };
}
