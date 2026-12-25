import type { Message, TokenUsage, Tool } from "./types.js";
import type { Skill } from "./skill/types.js";
import type { SandboxOptions } from "./tools/sandbox.js";

export interface SessionConfig {
  maxTurns: number;
  maxOutputTokens: number;
  cwd: string;
  /** Context window of the model; enables the pre-request token budget when set. */
  contextWindowTokens?: number;
  /** Opt-in workspace sandbox for run_shell. */
  sandbox?: SandboxOptions;
}

export interface Session {
  id: string;
  config: SessionConfig;
  messages: Message[];
  turns: number;
}

export interface ContextAssembler {
  build(session: Session, tools: Tool[]): Promise<Message[]>;
  /**
   * Usage spent while assembling (an active compression summarises a slice of
   * history). The loop logs it as a `usage` event; absent means nothing to add.
   */
  takeUsage?(): TokenUsage | undefined;
}

export const SYSTEM_PROMPT =
  "You are Auriga, a terminal coding agent. Complete the goal by reading files, editing files, and running shell commands. Stop as soon as the goal is done.";

/** M1 context strategy: full replay (ADR-0001). Future compression/repo-map swaps this implementation only. */
export class FullReplayAssembler implements ContextAssembler {
  private systemPrompt: string;
  private skills: Skill[];

  constructor(systemPrompt: string = SYSTEM_PROMPT, skills: Skill[] = []) {
    this.systemPrompt = systemPrompt;
    this.skills = skills;
  }

  async build(session: Session, tools: Tool[]): Promise<Message[]> {
    const toolList = tools.map((t) => `- ${t.name}: ${t.description}`).join("\n");
    const skillList = this.skills.length
      ? `\n\nAvailable skills:\n${this.skills
          .map((s) => {
            const meta = [
              s.version !== undefined ? `v${s.version}` : "",
              s.source !== undefined ? `source ${s.source}` : "",
            ].filter(Boolean);
            return `- ${s.name}${meta.length > 0 ? ` (${meta.join(", ")})` : ""}: ${s.description}`;
          })
          .join("\n")}`
      : "";
    const system: Message = {
      role: "system",
      content: `${this.systemPrompt}\n\nAvailable tools:\n${toolList}${skillList}`,
    };
    return [system, ...session.messages];
  }
}
