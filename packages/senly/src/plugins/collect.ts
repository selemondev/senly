import type {
	SenlyAnyPlugin,
	SenlyPluginEvents,
	SenlyPluginSchema,
} from "./types";

export type SenlyPluginNode = {
	plugin: SenlyAnyPlugin;
	namespace: string;
	events: SenlyPluginEvents;
	schema: SenlyPluginSchema;
};

export type SenlyPluginGraph = {
	nodes: SenlyPluginNode[];
};

export const usesEventDelivery = (plugin: SenlyAnyPlugin, hook: string) => {
	if (hook === "onCustomerResolved") return false;
	if (hook === "onBenefitGranted" || hook === "onBenefitRevoked")
		return plugin.benefitHookDelivery === "event";
	return true;
};

const lastPathSegment = (value: string): string => {
	const normalized = value.replace(/^@/, "");
	const parts = normalized.split("/");
	return parts[parts.length - 1] || normalized;
};

export const pluginIdToNamespace = (id: string): string => {
	const segment = lastPathSegment(id);
	return segment
		.split(/[-_.:/]+/)
		.filter(Boolean)
		.map((part, index) =>
			index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1),
		)
		.join("");
};

export const collectPluginGraph = (
	plugins: readonly SenlyAnyPlugin[],
): SenlyPluginGraph => ({
	nodes: plugins.map((plugin) => ({
		plugin,
		namespace: pluginIdToNamespace(plugin.id),
		events: plugin.events ?? {},
		schema: plugin.schema ?? {},
	})),
});
