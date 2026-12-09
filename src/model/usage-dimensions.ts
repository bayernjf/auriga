/**
 * Org attribution for hub usage rows (Tier0 org M3 F3.1).
 *
 * The hub ledger can answer "what did this task cost" only when a usage row
 * carries the org ids the call belonged to. `@bayjf/model-kit` and the hub
 * have supported the three dimensions for a while; what was missing was the
 * product end — a session that never asked which org slot it was running in,
 * so every row landed with all three NULL and the cost board could only
 * attribute spend to the project as a whole.
 *
 * Field names stay snake_case here because that is exactly the wire shape the
 * kit forwards; translating to camelCase on the way in would only add a rename
 * step between the env var and the JSON key.
 */
export interface UsageDimensions {
  position_id?: string;
  department_id?: string;
  task_id?: string;
}

/** Env var per dimension, one place so a test can assert the mapping. */
const ENV_BY_KEY: Record<keyof UsageDimensions, string> = {
  position_id: "AURIGA_USAGE_POSITION_ID",
  department_id: "AURIGA_USAGE_DEPARTMENT_ID",
  task_id: "AURIGA_USAGE_TASK_ID",
};

/**
 * Read the dimensions from the process environment.
 *
 * A blank or whitespace-only value counts as unset: the hub validates each id
 * with `z.string().min(1)`, so forwarding `"  "` would turn a session's whole
 * accounting into a 400 rather than simply missing one attribution axis. All
 * three absent yields `undefined` so the caller sends no keys at all instead
 * of three empty ones.
 */
export function usageDimensionsFromEnv(
  env: Record<string, string | undefined>,
): UsageDimensions | undefined {
  const out: UsageDimensions = {};
  for (const key of Object.keys(ENV_BY_KEY) as (keyof UsageDimensions)[]) {
    const value = env[ENV_BY_KEY[key]]?.trim();
    if (value) out[key] = value;
  }
  return out.position_id || out.department_id || out.task_id ? out : undefined;
}
