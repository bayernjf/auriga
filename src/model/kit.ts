import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelKit, ResolvedModel, UsageInput } from "@bayjf/model-kit";
import type { Message, TokenUsage, Tool } from "../types.js";
import type { ModelAdapter } from "./adapter.js";
import { OpenAIAdapter } from "./openai.js";
import type { UsageDimensions } from "./usage-dimensions.js";

/**
 * model-hub access through `@bayjf/model-kit`.
 *
 * The kit owns catalog pull, ETag caching, background refresh, alias
 * resolution and the usage contract. It deliberately does not own the request
 * driver: its `chat`/`stream` read only `content` and `delta`, so tool calls —
 * the whole point of an agent harness — never reach the caller. Auriga keeps
 * its own OpenAI-compatible driver and takes from the kit exactly the four
 * things the hub owes a product: the catalog, the resolution, the credentials
 * and the reporting call.
 */

export interface ModelKitConfig {
  /** Hub base URL, e.g. http://127.0.0.1:8791 */
  hubUrl: string;
  /** Project token (Authorization: Bearer) for /pub/v1/* */
  hubToken: string;
  /** Target model code or alias; defaults to role=primary, then the first model. */
  model?: string;
  /** Usage dimension: chat (default), dream or eval. */
  feature?: string;
  /** Per-request deadline in ms; absent means the adapter default. */
  requestTimeoutMs?: number;
  /** Optional deadline in ms until the first response activity arrives. */
  firstResponseTimeoutMs?: number;
  /** Optional max silence in ms between streaming response chunks. */
  streamIdleTimeoutMs?: number;
  /** Catalog cache path; defaults to `~/.auriga/hub-catalog.json`. */
  cachePath?: string;
  /** Fetch override: catalog pull, chat and usage reports share it. */
  fetchImpl?: typeof fetch;
  /** Usage-report failure observer; reporting itself never throws. */
  onUsageReportError?: (reason: string) => void;
  /**
   * Org attribution stamped onto every usage row (position / department /
   * task). Without it the ledger keeps the tokens but cannot say which org
   * slot spent them.
   */
  usageDimensions?: UsageDimensions;
}

/** Default catalog cache location: `~/.auriga/hub-catalog.json`. */
export function defaultKitCachePath(home: string = homedir()): string {
  return join(home, ".auriga", "hub-catalog.json");
}

type ModelKitModule = typeof import("@bayjf/model-kit");

/**
 * The kit is loaded on first use, not at import time. `dist/model/kit.js` is
 * part of every install, and a top-level import made the whole CLI — `--version`
 * included — depend on a package only hub users have. Loading it here keeps a
 * plain provider or the mock working and turns a missing kit into one sentence
 * at the point that actually needs it.
 */
let kitModule: Promise<ModelKitModule> | undefined;

/** `import()` of a package that is not installed: Node spells it ERR_MODULE_NOT_FOUND. */
function isMissingPackage(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND";
}

/**
 * The sentence a user gets when the optional kit is unavailable, kept as a
 * pure function so the wording — and the absence of resolver internals — can
 * be asserted without an install that is missing the package.
 */
export function kitLoadError(err: unknown): Error {
  if (isMissingPackage(err)) {
    // No raw resolver message here: it embeds the absolute path of this
    // install, which means nothing to a user and reads like a crash.
    return new Error(
      "model-hub support needs the optional @bayjf/model-kit package; " +
        "install it, or configure an OpenAI-compatible endpoint instead",
    );
  }
  const reason = err instanceof Error ? err.message : String(err);
  return new Error(`model-hub support failed to load @bayjf/model-kit: ${reason}`);
}

function loadKitModule(): Promise<ModelKitModule> {
  kitModule ??= import("@bayjf/model-kit").catch((err: unknown) => {
    kitModule = undefined;
    throw kitLoadError(err);
  });
  return kitModule;
}

/**
 * One kit per hub+cache: `init()` pulls the catalog and starts a refresh timer,
 * so building one per session would multiply both. Sessions share the catalog
 * and differ only in the alias they resolve.
 */
const kitPool = new Map<string, Promise<ModelKit>>();

function kitFor(config: ModelKitConfig): Promise<ModelKit> {
  const cachePath = config.cachePath ?? defaultKitCachePath();
  const key = `${config.hubUrl}|${cachePath}`;
  const pooled = kitPool.get(key);
  if (pooled) return pooled;
  const created = (async () => {
    const { initModelKit } = await loadKitModule();
    return initModelKit({
      hubUrl: config.hubUrl,
      token: config.hubToken,
      cachePath,
      // One fetch for the catalog, the chat call and the usage report: a
      // caller that injects a stub must not leave one of the three live.
      ...(config.fetchImpl ? { fetch: config.fetchImpl } : {}),
      // Auriga resolves once per adapter and never reroutes mid-session, so the
      // budget layer would fetch a summary nothing reads and never degrade.
      budgetEnforcement: "off",
      ...(config.onUsageReportError ? { onUsageReportError: config.onUsageReportError } : {}),
    });
  })();
  kitPool.set(key, created);
  // A failed init must not poison every later session with the same config.
  void created.catch(() => kitPool.delete(key));
  return created;
}

/**
 * Text-capable entries, tolerating a catalog that predates `modalities`.
 * Filtering without the field would throw inside the kit, so a hub older than
 * the modality column still yields a usable list instead of an empty session.
 */
function textModels(kit: ModelKit): ResolvedModel[] {
  try {
    return kit.list("text");
  } catch {
    // Catalog entries without `modalities`: the filter itself throws. Take the
    // whole list rather than starting a session with no model at all.
    return kit.list();
  }
}

/**
 * Wait for usage reports that are still in flight.
 *
 * The reporter is fire-and-forget: a process that exits right after the last
 * model reply drops that row. Auriga is a short-lived CLI, so every exit path
 * routes through here. A session that never loaded the kit has nothing to
 * flush, and loading it here just to ask would pull a catalog for no reason.
 */
export async function flushHubUsage(): Promise<void> {
  if (!kitModule) return;
  const loaded = await kitModule.catch(() => undefined);
  if (!loaded) return;
  await loaded.flushUsageReports();
}

/** Test hook: drop pooled kits so a fresh hub config takes effect. */
export function resetKitPool(): void {
  for (const pending of kitPool.values()) {
    void pending.then((kit) => kit.stop()).catch(() => undefined);
  }
  kitPool.clear();
}

/**
 * The hub catalog as the ACP `model` option sees it: one entry per assignment,
 * labelled by alias (what a client can select) rather than by upstream model
 * code (several assignments can share one code).
 */
export async function listHubModels(
  config: ModelKitConfig,
): Promise<{ current: string; options: Array<{ value: string; name: string }> } | null> {
  const kit = await kitFor(config);
  const models = textModels(kit);
  if (models.length === 0) return null;
  const options = models.map((entry) => {
    const value = entry.alias ?? entry.model;
    return { value, name: entry.displayName ?? value };
  });
  const primary = models.find((entry) => entry.role === "primary") ?? models[0]!;
  const preferred = config.model ?? primary.alias ?? primary.model;
  // A configured model the catalog does not list stays selectable, or the
  // client would be stuck with a value it cannot see.
  const known = options.some((option) => option.value === preferred);
  return {
    current: preferred,
    options: known ? options : [{ value: preferred, name: preferred }, ...options],
  };
}

/**
 * HTTP status to report for a failed call: the provider's status when there
 * was one, 499 for auriga's own deadline, 0 for a transport failure. Errors
 * before a request was sent (catalog resolution, bad protocol) stay undefined.
 */
function failureStatus(error: unknown): number | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    const status = (current as { status?: unknown }).status;
    if (typeof status === "number") return status;
    if (current instanceof Error) {
      if (/timed out after/i.test(current.message)) return 499;
      if (
        current.name === "AbortError" ||
        current.name === "StreamInterruptedError" ||
        /fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket|network|aborted|stream interrupted/i.test(current.message)
      ) {
        return 0;
      }
      current = current.cause;
      continue;
    }
    break;
  }
  return undefined;
}

/** The catalog entry auriga picked, plus what the usage report needs about it. */
interface ResolvedTarget {
  model: ResolvedModel;
  project: string;
}

/**
 * Adapter backed by the hub catalog. Resolution happens once per adapter: the
 * alias, the credential and the pricing a call used are what its usage report
 * must carry, so re-resolving mid-session would misattribute spend.
 */
export class ModelKitAdapter implements ModelAdapter {
  /** 用量上报的场景标签，默认 chat；dream/analysis 子流程会临时改它。 */
  feature: string | undefined;

  private readonly config: ModelKitConfig;
  private readonly fetchImpl: typeof fetch;
  private kit: Promise<ModelKit> | null = null;
  private target: ResolvedTarget | null = null;
  private inner: OpenAIAdapter | null = null;
  private usage: TokenUsage | undefined;

  constructor(config: ModelKitConfig, fetchImpl: typeof fetch = config.fetchImpl ?? fetch) {
    this.feature = config.feature;
    this.fetchImpl = fetchImpl;
    // One field, two readers: the adapter reports usage with it and the kit
    // pulls the catalog with it, so a caller cannot end up with a stubbed
    // catalog and a live usage endpoint.
    this.config = { ...config, fetchImpl };
  }

  get lastUsage(): TokenUsage | undefined {
    return this.usage ?? this.inner?.lastUsage;
  }

  /** Assignment id the current model resolved to; absent before first call. */
  get assignmentId(): string | null {
    return this.target?.model.assignmentId || null;
  }

  /** Configured alias, or the resolved model code once the catalog answered. */
  get lastModel(): string | undefined {
    return this.config.model ?? this.target?.model.model;
  }

  private async resolve(): Promise<ResolvedTarget> {
    if (this.target) return this.target;
    this.kit ??= kitFor(this.config);
    const kit = await this.kit;

    const alias = this.config.model;
    const model = alias === undefined ? this.fallbackModel(kit) : kit.resolve(alias);
    if (model.protocol !== "openai-compatible") {
      throw new Error(`unsupported model protocol: ${model.protocol}`);
    }

    this.target = { model, project: kit.project ?? "auriga" };
    return this.target;
  }

  /**
   * No alias configured: take the primary text model, then any model at all.
   * `primary()` throws when the catalog has no primary, and a catalog with a
   * single non-primary assignment is still a usable catalog.
   */
  private fallbackModel(kit: ModelKit): ResolvedModel {
    try {
      return kit.primary("text");
    } catch {
      const any = textModels(kit)[0] ?? kit.list()[0];
      if (!any) throw new Error("model hub returned no models");
      return any;
    }
  }

  /**
   * One inner adapter for the whole session: usage lives on the instance, and
   * the deadline must survive across calls, so rebuilding it per call would
   * throw the token accounting away.
   */
  private async delegate(): Promise<OpenAIAdapter> {
    if (this.inner) return this.inner;
    const { model } = await this.resolve();
    const timeout = this.config.requestTimeoutMs;
    const firstTimeout = this.config.firstResponseTimeoutMs;
    const idleTimeout = this.config.streamIdleTimeoutMs;
    this.inner = new OpenAIAdapter(
      {
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.model,
        chatPath: model.endpoints.chat ?? "/chat/completions",
        ...(timeout !== undefined ? { requestTimeoutMs: timeout } : {}),
        ...(firstTimeout !== undefined ? { firstResponseTimeoutMs: firstTimeout } : {}),
        ...(idleTimeout !== undefined ? { streamIdleTimeoutMs: idleTimeout } : {}),
      },
      this.fetchImpl,
    );
    return this.inner;
  }

  /**
   * One report body for both outcomes. The hub prices the row from
   * `assignment_id`; token counts come from the provider's own usage object.
   * `cached` and `degraded` are required by the ledger schema even when false.
   */
  private usageInput(httpStatus: number, usage: TokenUsage | undefined): UsageInput {
    const target = this.target!;
    return {
      project: target.project,
      feature: this.feature?.trim() || "chat",
      billingSource: "builtin",
      model: target.model,
      inputTokens: usage?.promptTokens ?? 0,
      outputTokens: usage?.completionTokens ?? 0,
      ...(usage?.cacheReadTokens !== undefined ? { cacheReadTokens: usage.cacheReadTokens } : {}),
      ...(usage?.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
      httpStatus,
      cached: (usage?.cacheReadTokens ?? 0) > 0,
      degraded: false,
      // The kit forwards these to position_id / department_id / task_id and
      // omits each one that is absent; passing an object with no keys would be
      // harmless, but not passing it at all keeps the body byte-identical to
      // every pre-F3.1 row.
      ...(this.config.usageDimensions ? { usageDimensions: this.config.usageDimensions } : {}),
    };
  }

  /**
   * Fire-and-forget report. The tracked variant, not `postUsage`: the promise
   * lands in the kit's in-flight set, which is what `flushHubUsage` drains at
   * exit. Calling `postUsage` directly here would leave the last row of a
   * session with nothing waiting on it.
   */
  private reportSuccess(): void {
    if (!this.target) return;
    const usage = this.lastUsage;
    // A successful call with no provider usage is left unreported rather than
    // recorded as free; a failure is different and is reported below.
    if (!usage) return;
    this.queue(this.usageInput(200, usage));
  }

  /**
   * A failed call still spends provider time and may carry partial usage (a
   * stream that died after its usage chunk). Report it with the real status;
   * an error before the request left the process has no status and no row.
   */
  private reportFailure(error: unknown): void {
    if (!this.target) return;
    const status = failureStatus(error);
    if (status === undefined) return;
    this.queue(this.usageInput(status, this.lastUsage));
  }

  private queue(input: UsageInput): void {
    void loadKitModule()
      .then(({ reportUsageInBackground }) =>
        reportUsageInBackground(
          this.config.hubUrl,
          this.config.hubToken,
          this.fetchImpl,
          input,
          this.config.onUsageReportError,
        ),
      )
      .catch(() => {
        // The call already settled; a missing kit here is a reporting gap the
        // hub will show as unreported, and it must not surface as a failed turn.
      });
  }

  async generate(messages: Message[], tools: Tool[], signal?: AbortSignal): Promise<Message> {
    try {
      const reply = await (await this.delegate()).generate(messages, tools, signal);
      this.usage = this.inner?.lastUsage;
      this.reportSuccess();
      return reply;
    } catch (error) {
      this.usage = this.inner?.lastUsage;
      this.reportFailure(error);
      throw error;
    }
  }

  async generateStream(
    messages: Message[],
    tools: Tool[],
    onDelta: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<Message> {
    try {
      const reply = await (await this.delegate()).generateStream(messages, tools, onDelta, signal);
      this.usage = this.inner?.lastUsage;
      this.reportSuccess();
      return reply;
    } catch (error) {
      this.usage = this.inner?.lastUsage;
      this.reportFailure(error);
      throw error;
    }
  }
}
