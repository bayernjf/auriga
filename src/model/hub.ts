import type { Message, TokenUsage, Tool } from "../types.js";
import type { ModelAdapter } from "./adapter.js";
import { OpenAIAdapter } from "./openai.js";

export interface ModelHubConfig {
  /** Hub base URL, e.g. http://127.0.0.1:8791 */
  hubUrl: string;
  /** Project token (Authorization: Bearer) for GET /pub/v1/models */
  hubToken: string;
  /** Target model code or alias; defaults to role=primary, then the first model. */
  model?: string;
  /** Per-request deadline in ms; absent means the adapter default. */
  requestTimeoutMs?: number;
}

interface ProjectedModel {
  model: string;
  alias: string | null;
  role: string;
  protocol: string;
  base_url: string;
  api_key: string;
  endpoints: { chat?: string };
}

/** One entry of the hub catalog; `alias` is the name a client picks a model by. */
export type HubModel = ProjectedModel;

/**
 * The catalog behind `GET /pub/v1/models`. The adapter resolves a model through
 * it, and the ACP `model` config option lists it, so both read one source.
 */
export async function fetchHubCatalog(
  config: Pick<ModelHubConfig, "hubUrl" | "hubToken">,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<HubModel[]> {
  const res = await fetchImpl(`${config.hubUrl}/pub/v1/models`, {
    headers: { Authorization: `Bearer ${config.hubToken}` },
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) {
    throw new Error(`model hub catalog failed: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as { models?: ProjectedModel[] };
  return data.models ?? [];
}

interface ResolvedModel {
  baseUrl: string;
  apiKey: string;
  model: string;
  chatPath: string;
}

/**
 * model-hub is a catalog + key/budget service, not an LLM proxy: clients pull
 * GET /pub/v1/models, then call the upstream provider directly. This adapter
 * resolves the catalog once and delegates to the OpenAI-compatible protocol.
 */
export class ModelHubAdapter implements ModelAdapter {
  private config: ModelHubConfig;
  private fetchImpl: typeof fetch;
  private resolved: ResolvedModel | null = null;
  private inner: OpenAIAdapter | null = null;

  constructor(config: ModelHubConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  private async resolve(signal?: AbortSignal): Promise<ResolvedModel> {
    if (this.resolved) return this.resolved;

    const models = await fetchHubCatalog(this.config, this.fetchImpl, signal);
    if (models.length === 0) throw new Error("model hub returned no models");

    const target = this.config.model
      ? models.find((m) => m.model === this.config.model || m.alias === this.config.model)
      : models.find((m) => m.role === "primary") ?? models[0];
    if (!target) throw new Error(`model "${this.config.model}" not found in hub catalog`);
    if (target.protocol !== "openai-compatible") {
      throw new Error(`unsupported model protocol: ${target.protocol}`);
    }

    this.resolved = {
      baseUrl: target.base_url,
      apiKey: target.api_key,
      model: target.model,
      chatPath: target.endpoints.chat ?? "/chat/completions",
    };
    return this.resolved;
  }

  get lastUsage(): TokenUsage | undefined {
    return this.inner?.lastUsage;
  }

  /**
   * One inner adapter for the whole session: usage lives on the instance, so
   * rebuilding it per call would throw the token accounting away.
   */
  private async delegate(signal?: AbortSignal): Promise<OpenAIAdapter> {
    if (this.inner) return this.inner;
    const r = await this.resolve(signal);
    const timeout = this.config.requestTimeoutMs;
    this.inner = new OpenAIAdapter(
      { baseUrl: r.baseUrl, apiKey: r.apiKey, model: r.model, chatPath: r.chatPath, ...(timeout !== undefined ? { requestTimeoutMs: timeout } : {}) },
      this.fetchImpl,
    );
    return this.inner;
  }

  async generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message> {
    return (await this.delegate(signal)).generate(messages, tools, signal);
  }

  /**
   * model-hub is not a proxy, so streaming is the upstream's: the hub path used
   * to fall back to `generate` and produced no text deltas at all, which left
   * every host built on `onDelta` (the ACP server included) without a stream.
   */
  async generateStream(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message> {
    return (await this.delegate(signal)).generateStream(messages, tools, onDelta, signal);
  }
}
