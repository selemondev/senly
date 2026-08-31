import type { PaymentContext } from "../types/context";
import type { SenlyOptions } from "../types/init";
import { collectPluginGraph } from "./collect";
import type { ResolvedSenlyPlugin } from "./link";
import { linkPlugins } from "./link";
import { runPlugins } from "./run";
import type { SenlyAnyPlugin } from "./types";
import { validatePluginGraph } from "./validate";

export { pluginIdToNamespace } from "./collect";
export { isSenlyPluginError, SenlyPluginError } from "./errors";
export type { ResolvedSenlyPlugin } from "./link";
export { dispatchPluginLifecycleHook } from "./run";

/**
 * Plugin resolution runs as four explicit phases:
 *
 *   1. collect  — manifests → pure plugin graph (no plugin code runs)
 *   2. validate — whole-graph diagnostics, all reported at once
 *   3. link     — build contexts, evaluate contribution factories,
 *                 collision-check endpoints, fill registries, start jobs
 *   4. run      — execute each plugin's `init` in declared order
 *
 * Any failure in any phase aborts startup.
 */
export const resolveSenlyPlugins = async <
	Options extends SenlyOptions = SenlyOptions,
>(
	ctx: PaymentContext<Options>,
	coreEndpointSignatures: Map<string, string> = new Map(),
): Promise<ResolvedSenlyPlugin[]> => {
	const plugins = [...(ctx.options.plugins ?? [])] as SenlyAnyPlugin[];

	if (plugins.length === 0) {
		return [];
	}

	const graph = collectPluginGraph(plugins);

	const coreTableNames = new Set(
		Object.values(ctx.tables).map((table) => table.modelName),
	);
	validatePluginGraph(graph, coreTableNames);

	// Event declarations gain runtime authority before link so that
	// `internalAdapter.createEvent` accepts plugin event types during
	// linking and initialization.
	const declaredPluginEvents: PaymentContext<Options>["pluginEvents"] = {};
	for (const node of graph.nodes) {
		declaredPluginEvents[node.plugin.id] = node.events;
	}
	ctx.pluginEvents = declaredPluginEvents;

	const resolved = linkPlugins(ctx, graph, coreEndpointSignatures);

	ctx.plugins = resolved;

	const pluginNamespaces: PaymentContext<Options>["pluginNamespaces"] = {};
	const pluginServerNamespaces: PaymentContext<Options>["pluginServerNamespaces"] =
		{};
	const pluginSchemas: PaymentContext<Options>["pluginSchemas"] = {};

	for (const plugin of resolved) {
		pluginNamespaces[plugin.namespace] = plugin.endpoints ?? {};
		pluginServerNamespaces[plugin.namespace] =
			plugin.wrappedServerEndpoints ?? {};
		pluginSchemas[plugin.id] = plugin.schema ?? {};
	}

	ctx.pluginNamespaces = pluginNamespaces;
	ctx.pluginServerNamespaces = pluginServerNamespaces;
	ctx.pluginSchemas = pluginSchemas;

	await runPlugins(resolved);

	return resolved;
};
