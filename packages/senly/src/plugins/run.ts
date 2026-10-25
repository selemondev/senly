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

/** Runs each plugin's `init` in order; job workers start only after all of them, so persisted jobs never reach an uninitialized plugin. */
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

// Call only after the state change commits; one plugin's error is logged and never reaches the others or the caller.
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

/** Runs before the write, so a plugin's error rejects the benefit change; nothing is caught. */
export const dispatchPluginValidateBenefit = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	input: { type: string; properties: Record<string, unknown> },
): Promise<void> => {
	for (const resolved of plugins ?? []) {
		await resolved.plugin.validateBenefit?.(input, resolved.pluginContext);
	}
};
