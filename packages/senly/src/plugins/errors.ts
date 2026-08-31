import type { SenlyPluginErrorDefinition } from "./types";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export class SenlyPluginError extends Error {
	readonly pluginId: string;
	readonly code: string;
	readonly statusCode: number;

	constructor(
		pluginId: string,
		definition: SenlyPluginErrorDefinition,
		overrides?: { message?: string; statusCode?: number },
	) {
		super(overrides?.message ?? definition.message);
		this.name = "SenlyPluginError";
		this.pluginId = pluginId;
		this.code = definition.code;
		this.statusCode = overrides?.statusCode ?? definition.statusCode ?? 500;
	}
}

export const isSenlyPluginError = (value: unknown): value is SenlyPluginError =>
	value instanceof SenlyPluginError ||
	(isPlainObject(value) &&
		typeof value.pluginId === "string" &&
		typeof value.code === "string" &&
		typeof value.statusCode === "number");

export type SenlyPluginErrorFactory = (overrides?: {
	message?: string;
	statusCode?: number;
}) => SenlyPluginError;

export type SenlyPluginErrorFactories<
	T extends Record<string, SenlyPluginErrorDefinition>,
> = {
	[K in keyof T]: SenlyPluginErrorFactory;
};

/**
 * Define a plugin's error contract next to the logic that throws it. Each
 * definition becomes a factory producing a typed `SenlyPluginError`, which
 * the API layer normalizes into a `plugin_error` response.
 *
 * ```ts
 * const errors = defineSenlyErrors("xero", {
 *   invoiceNotSynced: {
 *     code: "XERO_INVOICE_NOT_SYNCED",
 *     message: "The invoice has not been synced to Xero.",
 *     statusCode: 404,
 *   },
 * });
 *
 * throw errors.invoiceNotSynced();
 * ```
 */
export const defineSenlyErrors = <
	const T extends Record<string, SenlyPluginErrorDefinition>,
>(
	pluginId: string,
	definitions: T,
): SenlyPluginErrorFactories<T> => {
	const factories = {} as SenlyPluginErrorFactories<T>;

	for (const [key, definition] of Object.entries(definitions)) {
		factories[key as keyof T] = (overrides) =>
			new SenlyPluginError(pluginId, definition, overrides);
	}

	return factories;
};
