import type { ResolvedSenlyPlugin } from "./link";
import { createPluginLogger } from "./link";
import type { SenlyAnyPlugin, SenlyPluginContext } from "./types";

const closePluginJobResources = async (
	resolved: readonly ResolvedSenlyPlugin[],
): Promise<void> => {
	for (const entry of resolved) {
		try {
			await entry.jobWorker?.close();
			await entry.jobQueue?.close();
		} catch (error) {
			createPluginLogger(entry.id).error(
				"Failed to close plugin job resources during startup abort.",
				error,
			);
		}
	}
};

/**
 * Run phase: execute each plugin's `init` in declared order. A failing `init`
 * aborts startup and closes the queues the link phase opened. Job workers start
 * only after every `init`, so persisted jobs never hit an uninitialized plugin.
 */
export const runPlugins = async (
	resolved: readonly ResolvedSenlyPlugin[],
): Promise<void> => {
	for (const entry of resolved) {
		try {
			await entry.plugin.init?.(entry.pluginContext);
		} catch (error) {
			createPluginLogger(entry.id).error(
				"Plugin initialization failed.",
				error,
			);
			await closePluginJobResources(resolved);
			throw error;
		}
	}

	for (const entry of resolved) {
		try {
			entry.jobWorker = entry.startJobWorker?.();
		} catch (error) {
			createPluginLogger(entry.id).error(
				"Plugin job worker failed to start.",
				error,
			);
			await closePluginJobResources(resolved);
			throw error;
		}
	}
};

// Dispatch a typed lifecycle hook (see SenlyPluginHooks) to every resolved
// plugin that implements it. Errors from one plugin are isolated so a single
// misbehaving plugin cannot break the others or the caller. Intended to run
// AFTER the state change has committed.
export const dispatchPluginLifecycleHook = async <
	Name extends keyof NonNullable<SenlyAnyPlugin["hooks"]>,
>(
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	name: Name,
	event: Parameters<NonNullable<NonNullable<SenlyAnyPlugin["hooks"]>[Name]>>[0],
): Promise<void> => {
	for (const resolved of plugins ?? []) {
		const handler = resolved.plugin.hooks?.[name];
		if (!handler) continue;
		try {
			await (
				handler as (
					e: typeof event,
					ctx: SenlyPluginContext,
				) => void | Promise<void>
			)(event, resolved.pluginContext);
		} catch (error) {
			createPluginLogger(resolved.id).error(
				`Plugin lifecycle hook '${String(name)}' failed.`,
				error,
			);
		}
	}
};
