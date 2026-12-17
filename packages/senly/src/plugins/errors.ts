import * as z from "zod";

import type { SenlyPluginErrorDefinition } from "./types";

const foreignPluginErrorSchema = z.object({
	pluginId: z.string(),
	code: z.string(),
	statusCode: z.number(),
});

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
	foreignPluginErrorSchema.safeParse(value).success;

export type SenlyPluginErrorFactory = (overrides?: {
	message?: string;
	statusCode?: number;
}) => SenlyPluginError;

export type SenlyPluginErrorFactories<
	T extends Record<string, SenlyPluginErrorDefinition>,
> = {
	[K in keyof T]: SenlyPluginErrorFactory;
};

export const defineSenlyErrors = <
	const T extends Record<string, SenlyPluginErrorDefinition>,
>(
	pluginId: string,
	definitions: T,
): SenlyPluginErrorFactories<T> => {
	const entries: [string, SenlyPluginErrorFactory][] = Object.entries(
		definitions,
	).map(([key, definition]) => [
		key,
		(overrides) => new SenlyPluginError(pluginId, definition, overrides),
	]);

	// SAFETY: `entries` is built directly from `Object.entries(definitions)`, so its keys match `keyof T` and every value is a `SenlyPluginErrorFactory`.
	return Object.fromEntries(entries) as SenlyPluginErrorFactories<T>;
};
