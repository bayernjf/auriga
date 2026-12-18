/**
 * System prompt composition (design §10 and 14 §5.1). One entry point for every
 * host: the versioned prompt is the base, `AGENTS.md` goes on top of it, the
 * memory index follows, and what the host appends (`--append-system-prompt`, an
 * ACP client's `systemPrompt`) goes last so it can override anything above. The
 * tool and skill lists are added after this by the assembler.
 */
export interface SystemPromptParts {
  /** The versioned prompt in force (RSI), or the built-in instructions. */
  base: string;
  /** `AGENTS.md` text collected from the workspace. */
  agentsMd?: string;
  /** Rendered memory index; empty or undefined adds nothing (zero bytes on an empty store). */
  memoryIndex?: string;
  /** What the host appends. */
  appended?: string;
}

export function composeSystemPrompt(parts: SystemPromptParts): string {
  const sections = [parts.base];
  const agentsMd = parts.agentsMd?.trim();
  if (agentsMd) sections.push(`Project instructions (AGENTS.md):\n${agentsMd}`);
  const memoryIndex = parts.memoryIndex?.trim();
  if (memoryIndex) sections.push(`Memory (index only; read_memory for the full entry):\n${memoryIndex}`);
  const appended = parts.appended?.trim();
  if (appended) sections.push(appended);
  return sections.join("\n\n");
}