import type { Message, TokenUsage, Tool } from "../types.js";
import type { ModelAdapter, ModelSwitchEvent } from "./adapter.js";
import { ModelFallbackError, failureReason, isFallbackEligible, type ModelAttemptFailure } from "./resilience.js";

export interface FallbackTarget {
  /** Label shown in audit events (hub alias or direct model code). */
  label: string;
  /** Lazily build the adapter; a fallback that never runs is never resolved. */
  create: () => ModelAdapter;
}

export interface FallbackModelOptions {
  targets: FallbackTarget[];
  feature?: string;
}

/**
 * Ordered fallback chain (AU-90). Each target is an independent ModelAdapter
 * with its own retry policy and usage reporting. Once a fallback answers, the
 * session sticks to it; a later failure continues down the chain.
 *
 * Only transient failures eligible for fallback switch models. Deterministic
 * failures (400/401/403/404), caller aborts and streams that already emitted
 * partial output fail immediately, so a tool call is never replayed and the
 * caller never sees duplicated text.
 */
export class FallbackModelAdapter implements ModelAdapter {
  private readonly targets: FallbackTarget[];
  private readonly adapters: Array<ModelAdapter | undefined>;
  private activeIndex = 0;
  private lastAttemptedIndex = 0;
  private currentModel: string | undefined;
  private featureValue: string | undefined;
  private audit: ModelSwitchEvent[] = [];

  constructor(options: FallbackModelOptions) {
    if (options.targets.length === 0) throw new Error("fallback requires at least one target");
    this.targets = options.targets;
    this.adapters = options.targets.map(() => undefined);
    this.featureValue = options.feature;
  }

  get feature(): string | undefined {
    return this.featureValue;
  }

  set feature(value: string | undefined) {
    this.featureValue = value;
    for (const adapter of this.adapters) {
      if (adapter) adapter.feature = value;
    }
  }

  get lastUsage(): TokenUsage | undefined {
    return this.adapters[this.lastAttemptedIndex]?.lastUsage;
  }

  get lastModel(): string | undefined {
    return this.currentModel;
  }

  drainAuditEvents(): ModelSwitchEvent[] {
    const events = this.audit;
    this.audit = [];
    return events;
  }

  private adapterAt(index: number): ModelAdapter {
    let adapter = this.adapters[index];
    if (!adapter) {
      adapter = this.targets[index]!.create();
      adapter.feature = this.featureValue;
      this.adapters[index] = adapter;
    }
    return adapter;
  }

  private async run<T>(
    attempt: (adapter: ModelAdapter) => Promise<T>,
    signal: AbortSignal | undefined,
    canFallback: (error: unknown) => boolean,
  ): Promise<T> {
    const failures: ModelAttemptFailure[] = [];
    for (let i = this.activeIndex; i < this.targets.length; i++) {
      const target = this.targets[i]!;
      const adapter = this.adapterAt(i);
      this.lastAttemptedIndex = i;
      this.currentModel = adapter.lastModel ?? target.label;
      try {
        const result = await attempt(adapter);
        this.activeIndex = i;
        this.currentModel = adapter.lastModel ?? target.label;
        return result;
      } catch (error) {
        failures.push({ model: adapter.lastModel ?? target.label, error });
        const last = i === this.targets.length - 1;
        if (signal?.aborted || last || !isFallbackEligible(error) || !canFallback(error)) {
          if (failures.length > 1) throw new ModelFallbackError(failures);
          throw error;
        }
        const next = this.targets[i + 1]!;
        const usage = adapter.lastUsage;
        this.audit.push({
          type: "model_switch",
          from: adapter.lastModel ?? target.label,
          to: next.label,
          reason: failureReason(error),
          ...(usage !== undefined ? { usage } : {}),
        });
      }
    }
    throw new Error("fallback chain ended unexpectedly");
  }

  generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message> {
    return this.run((adapter) => adapter.generate(messages, tools, signal), signal, () => true);
  }

  generateStream(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message> {
    let emitted = false;
    return this.run(
      (adapter) =>
        adapter.generateStream
          ? adapter.generateStream(
              messages,
              tools,
              (text) => {
                if (text !== "") emitted = true;
                onDelta(text);
              },
              signal,
            )
          : adapter.generate(messages, tools, signal).then((message) => {
              if (message.content !== "") {
                emitted = true;
                onDelta(message.content);
              }
              return message;
            }),
      signal,
      () => !emitted,
    );
  }
}
