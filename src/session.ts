import type { Message, Tool } from "./types.js";

export interface SessionConfig {
  maxTurns: number;
  maxOutputTokens: number;
  cwd: string;
}

export interface Session {
  id: string;
  config: SessionConfig;
  messages: Message[];
  turns: number;
}

export interface ContextAssembler {
  build(session: Session, tools: Tool[]): Promise<Message[]>;
}

export const SYSTEM_PROMPT =
  "You are Auriga, a terminal coding agent. Complete the goal by reading files, editing files, and running shell commands. Stop as soon as the goal is done.";

/** M1 context strategy: full replay (ADR-0001). Future compression/repo-map swaps this implementation only. */
export class FullReplayAssembler implements ContextAssembler {
  private systemPrompt: string;

  constructor(systemPrompt: string = SYSTEM_PROMPT) {
    this.systemPrompt = systemPrompt;
  }

  async build(session: Session, tools: Tool[]): Promise<Message[]> {
    const toolList = tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");
    const system: Message = {
      role: "system",
      content: `${this.systemPrompt}\n\nAvailable tools:\n${toolList}`,
    };
    return [system, ...session.messages];
  }
}
