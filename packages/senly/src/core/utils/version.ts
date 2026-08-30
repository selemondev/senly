/**
 * Refactor notes:
 * - Collapsed small version helpers to single expressions.
 * - Kept version resolution behavior unchanged.
 */
import { SCHEMA_VERSION_REGISTRY } from "../schemas/registry";

export const API_VERSIONS = Object.fromEntries(
	Object.entries(SCHEMA_VERSION_REGISTRY).map(([version, definition]) => [
		version,
		{
			releaseDate: definition.releaseDate,
			deprecated: definition.deprecated,
			sunsetDate: definition.sunsetDate,
		},
	]),
) as {
	[Version in keyof typeof SCHEMA_VERSION_REGISTRY]: {
		releaseDate: (typeof SCHEMA_VERSION_REGISTRY)[Version]["releaseDate"];
		deprecated: (typeof SCHEMA_VERSION_REGISTRY)[Version]["deprecated"];
		sunsetDate: (typeof SCHEMA_VERSION_REGISTRY)[Version]["sunsetDate"];
	};
};

export type ApiVersion = keyof typeof SCHEMA_VERSION_REGISTRY;

const VERSION_ORDER = Object.keys(SCHEMA_VERSION_REGISTRY).sort((left, right) =>
	left.localeCompare(right),
) as ApiVersion[];

export const LATEST_VERSION: ApiVersion = VERSION_ORDER.at(-1)!;
export const DEFAULT_VERSION: ApiVersion = LATEST_VERSION;

export const isValidVersion = (version: string): version is ApiVersion =>
	version in API_VERSIONS;

export const isDeprecated = (version: ApiVersion): boolean =>
	API_VERSIONS[version].deprecated;
