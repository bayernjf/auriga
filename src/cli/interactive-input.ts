/**
 * Compose one interactive message across multiple lines: a trailing single
 * backslash continues on the next line, anything else submits the buffer.
 * Kept pure so the CLI's line handling is testable without a TTY.
 */
export function appendInputLine(
  lines: string[],
  line: string,
): { lines: string[]; submit: boolean } {
  const continued = /(^|[^\\])\\$/.test(line);
  if (continued) return { lines: [...lines, line.slice(0, -1)], submit: false };
  return { lines: [...lines, line], submit: true };
}

export function composedText(lines: string[]): string {
  return lines.join("\n").trim();
}
