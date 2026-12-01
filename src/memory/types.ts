/** A single consolidated, reusable memory entry (ADR-0007 Semantic layer). */
export interface SemanticMemory {
  id: string;
  /** The lesson, technique, pitfall, or pattern, in one self-contained sentence. */
  content: string;
  /** Where this memory came from (session log path). */
  source: string;
  createdAt: string;
}
