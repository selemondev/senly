import { closeQueue } from "../queue/queues/queue.config";
import { shutdownWorker } from "../queue/workers/shutdown";
import type { BenefitResponse } from "../schemas";
import type { ResolvedSenlyPlugin } from "./link";
import { createPluginLogger } from "./link";
import type { SenlyAnyPlugin, SenlyPluginContext } from "./types";

const closePluginJobResources = async (
	resolved: readonly ResolvedSenlyPlugin[],
): Promise<void> => {
	for (const entry of resolved) {
		try {
			if (entry.jobWorker) await shutdownWorker(entry.jobWorker);
			if (entry.jobQueue) await closeQueue(entry.jobQueue);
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

export const runsPastDeadline = async (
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

type LifecycleHookName = keyof NonNullable<SenlyAnyPlugin["hooks"]>;
type LifecycleHookEvent<Name extends LifecycleHookName> = Parameters<
	NonNullable<NonNullable<SenlyAnyPlugin["hooks"]>[Name]>
>[0];

export type PluginHookOutcome =
	| { status: "completed" }
	| { status: "failed"; error: string };

export const runPluginLifecycleHook = async <Name extends LifecycleHookName>(
	resolved: ResolvedSenlyPlugin,
	name: Name,
	event: LifecycleHookEvent<Name>,
): Promise<PluginHookOutcome> => {
	const handler = resolved.plugin.hooks?.[name];
	if (!handler) return { status: "completed" };
	const timeoutMs = resolved.hookTimeoutMs ?? DEFAULT_PLUGIN_HOOK_TIMEOUT_MS;
	try {
		// SAFETY: `handler` was indexed by `name`, so it accepts `LifecycleHookEvent<Name>` and `SenlyPluginContext`.
		const invoke = handler as (
			e: LifecycleHookEvent<Name>,
			ctx: SenlyPluginContext,
		) => void | Promise<void>;
		const timedOut = await runsPastDeadline(
			() => invoke(event, resolved.pluginContext),
			timeoutMs,
		);
		if (timedOut) {
			const message = `Plugin lifecycle hook '${String(name)}' timed out after ${timeoutMs}ms.`;
			createPluginLogger(resolved.id).error(message);
			return { status: "failed", error: message };
		}
		return { status: "completed" };
	} catch (error) {
		createPluginLogger(resolved.id).error(
			`Plugin lifecycle hook '${String(name)}' failed.`,
			error,
		);
		return {
			status: "failed",
			error: error instanceof Error ? error.message : String(error),
		};
	}
};

export const dispatchPluginLifecycleHook = async <
	Name extends LifecycleHookName,
>(
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	name: Name,
	event: LifecycleHookEvent<Name>,
): Promise<void> => {
	for (const resolved of plugins ?? []) {
		if (
			(name === "onBenefitGranted" || name === "onBenefitRevoked") &&
			resolved.plugin.benefitHookDelivery === "event"
		)
			continue;
		await runPluginLifecycleHook(resolved, name, event);
	}
};

export const dispatchPluginValidateBenefit = async (
	plugins: readonly ResolvedSenlyPlugin[] | undefined,
	input: { type: string; properties: BenefitResponse["properties"] },
): Promise<void> => {
	for (const resolved of plugins ?? []) {
		await resolved.plugin.validateBenefit?.(input, resolved.pluginContext);
	}
};
