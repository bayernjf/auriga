import type { ModelAdapter } from "./adapter.js";

/** One value of the `model` config option. */
export interface ModelOption {
  value: string;
  name: string;
}

/**
 * Where an ACP session's model comes from, and what the client may switch it
 * to (design §7.9).
 *
 * `load` is best-effort and must never reject: a hub that cannot be reached
 * still leaves a usable session, it just offers no choice beyond the current
 * model. `make` builds a fresh adapter per session, so two sessions never
 * share model state (usage, an in-flight stream, a resolved catalog).
 */
export interface ModelCatalog {
  load: () => Promise<{ current: string; options: ModelOption[] }>;
  make: (value: string) => ModelAdapter;
}
