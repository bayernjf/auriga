/**
 * MCP `env` values are credentials: they must not reach a log line, a session
 * update, an error message or the model context (design §7.5 / §9.3). A server
 * can echo them back in an error or in tool output, so whatever crosses the
 * boundary is scrubbed here.
 *
 * Values shorter than four characters are left alone: they cannot be told
 * apart from ordinary text, and redacting them would mangle every message.
 */
const MIN_SECRET_LENGTH = 4;

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length < MIN_SECRET_LENGTH) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}
