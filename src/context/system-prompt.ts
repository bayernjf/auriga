/**
 * System prompt composition (design §10). One entry point for every host:
 * the versioned prompt is the base, `AGENTS.md` goes on top of it, and what
 * the host appends (`--append-system-prompt`, an ACP client's `systemPrompt`)
 * goes last. The tool and skill lists are added after this by the assembler.
 */
export interface SystemPromptParts {
  /** The versioned prompt in force (RSI), or the built-in instructions. */
  base: string;
  /** `AGENTS.md` text collected from the workspace. */
  agentsMd?: string;
  /** What the host appends. */
  appended?: string;
}

export function composeSystemPrompt(parts: SystemPromptParts): string {
  const sections = [parts.base];
  const agentsMd = parts.agentsMd?.trim();
  if (agentsMd) sections.push(`Project instructions (AGENTS.md):\n${agentsMd}`);
  const appended = parts.appended?.trim();
  if (appended) sections.push(appended);
  return sections.join("\n\n");
}
