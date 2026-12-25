import type { Message, Tool } from "../types.js";
import type { ContextAssembler, Session } from "../session.js";
import { latestUserQuery, RepositoryMap, type RepoMapOptions, type RepoMapReport } from "./repo-map.js";

/**
 * Adds a per-turn repository map without touching the loop or the inner
 * assembler. Composition order stays deterministic: base prompt, AGENTS.md,
 * memory index, host appendix, repo map, then tool/skill lists. Compression, if
 * enabled, remains inside this wrapper and applies only to history.
 */
export class RepoMapAssembler implements ContextAssembler {
  private readonly inner: ContextAssembler;
  private readonly map: RepositoryMap;
  lastReport?: RepoMapReport;

  constructor(inner: ContextAssembler, cwd: string, options: RepoMapOptions = {}) {
    this.inner = inner;
    this.map = new RepositoryMap(cwd, options);
  }

  async build(session: Session, tools: Tool[]): Promise<Message[]> {
    const messages = await this.inner.build(session, tools);
    const report = await this.map.build(latestUserQuery(session.messages));
    this.lastReport = report;
    if (!report.text) return messages;
    return messages.map((message, index) => {
      if (index !== 0 || message.role !== "system") return message;
      const marker = "\n\nAvailable tools:";
      const at = message.content.indexOf(marker);
      if (at === -1) {
        return { ...message, content: `${message.content}\n\nRepository map:\n${report.text}` };
      }
      return {
        ...message,
        content: `${message.content.slice(0, at)}\n\nRepository map:\n${report.text}${message.content.slice(at)}`,
      };
    });
  }

  takeUsage() {
    return this.inner.takeUsage?.();
  }
}
