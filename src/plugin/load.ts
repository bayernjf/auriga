import type { Plugin, PluginHost } from "./types.js";

/** A plugin whose register() threw during host assembly. */
export interface PluginLoadFailure {
  name: string;
  error: Error;
}

/**
 * Register plugins against a host, isolating failures (ADR-0005 fail-closed):
 * a plugin whose register() throws is skipped and the kernel still boots.
 * Failures are returned (not thrown) so the caller can surface them.
 */
export function registerPlugins(plugins: Plugin[], host: PluginHost): PluginLoadFailure[] {
  const failures: PluginLoadFailure[] = [];
  for (const plugin of plugins) {
    try {
      plugin.register(host);
    } catch (err) {
      failures.push({ name: plugin.name, error: err instanceof Error ? err : new Error(String(err)) });
    }
  }
  return failures;
}
