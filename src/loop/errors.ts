/** Stop walking the cause chain after this many links; a cyclic cause must not hang the loop. */
const MAX_CAUSE_DEPTH = 5;

/**
 * Standard classes whose message already reads on its own. Other names
 * (TimeoutError, AbortError, SystemError, …) carry information the message
 * lacks, so they are kept as a prefix.
 */
const SELF_DESCRIBING_NAMES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
]);

/**
 * Flatten an error and its `cause` chain into one line.
 *
 * Node's fetch rejects with a bare `TypeError: fetch failed`; whether it was a
 * header timeout, a reset or a DNS failure exists only on `cause`. Recording
 * just `message` turns every network failure into the same two words, which is
 * what left the AU-48 baselines impossible to diagnose after the fact.
 */
export function describeError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== null && current !== undefined && depth < MAX_CAUSE_DEPTH; depth++) {
    const item = current as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
    const text = current instanceof Error ? current.message : typeof item.message === "string" ? item.message : String(current);
    const name =
      typeof item.name === "string" && !SELF_DESCRIBING_NAMES.has(item.name) && !text.includes(item.name)
        ? `${item.name}: `
        : "";
    const code = typeof item.code === "string" && !text.includes(item.code) ? ` [${item.code}]` : "";
    const line = `${name}${text}${code}`;
    if (parts[parts.length - 1] !== line) parts.push(line);
    current = item.cause;
  }
  return parts.join(" ← caused by: ");
}
