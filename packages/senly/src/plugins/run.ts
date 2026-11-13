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

export const DEFAULT_PLUGIN_HOOK_TIMEOUT_MS = 30_000;

const TIMED_OUT = Symbol("timed out");

const runsPastDeadline = async (
	run: () => void | Promise<void>,
	timeoutMs: number,
): Promise<boolean> => {
	const deadline = Promise.withResolvers<typeof TIMED_OUT>();
	const timer = setTimeout(() => deadline.resolve(TIMED_OUT), timeoutMs);
	try {
		const invocation = (async () => run())();
		return (await Promise.race([invocation, deadline.promise])) === TIMED_OUT;
	} finally {
		clearTimeout(timer);
	}
};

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
		const timeoutMs = resolved.hookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS;
		try {
			const timedOut = await runsPastDeadline(
				() =>
					(
						handler as (
							e: typeof event,
							ctx: SenlyPluginContext,
						) => void | Promise<void>
					)(event, resolved.pluginContext),
				timeoutMs,
			);
			if (timedOut) {
				createPluginLogger(resolved.id).error(
					`Plugin lifecycle hook '${String(name)}' timed out after ${timeoutMs}ms.`,
				);
			}
		} catch (error) {
			createPluginLogger(resolved.id).error(
				`Plugin lifecycle hook '${String(name)}' failed.`,
				error,
			);
		}
	}
};

export const dispatchPluginValidateBenefit = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	input: { type: string; properties: Record<string, unknown> },
): Promise<void> => {
	for (const resolved of plugins ?? []) {
		await resolved.plugin.validateBenefit?.(input, resolved.pluginContext);
	}
};
