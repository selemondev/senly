import type {
	SenlyAnyPlugin,
	SenlyPluginEvents,
	SenlyPluginSchema,
} from "./types";

/**
 * One node of the plugin graph: a manifest plus its statically derivable
 * facts. Collection is pure — no plugin code runs, no side effects. The
 * graph is the single input for validation, linking, and future tooling
 * (`senly db generate`, `senly plugins inspect`).
 */
export type SenlyPluginNode = {
	plugin: SenlyAnyPlugin;
	namespace: string;
	events: SenlyPluginEvents;
	schema: SenlyPluginSchema;
};

export type SenlyPluginGraph = {
	nodes: SenlyPluginNode[];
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
