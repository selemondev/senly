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

/** Resolves plugins in four phases (collect, validate, link, run); a failure in any phase aborts startup. */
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

	// Register declared events before link so `createEvent` accepts plugin event types during link and init.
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
