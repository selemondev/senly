import { SenlyError } from "@senly/errors";

import { SCHEMA_VERSION_REGISTRY } from "../schemas/registry";

// SAFETY: entries come directly from SCHEMA_VERSION_REGISTRY so keys and metadata match the mapped type.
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

// SAFETY: Object.keys over SCHEMA_VERSION_REGISTRY yields only registered ApiVersion keys.
const VERSION_ORDER = Object.keys(SCHEMA_VERSION_REGISTRY).sort((left, right) =>
	left.localeCompare(right),
) as ApiVersion[];

export const LATEST_VERSION: ApiVersion = VERSION_ORDER.at(-1)!;
export const DEFAULT_VERSION: ApiVersion = LATEST_VERSION;

export const isValidVersion = (version: string): version is ApiVersion =>
	VERSION_ORDER.some((supported) => supported === version);

export const isDeprecated = (version: ApiVersion): boolean =>
	API_VERSIONS[version].deprecated;

export const assertSupportedApiVersion = (
	version: string | undefined,
): ApiVersion => {
	if (!version) {
		throw new SenlyError(
			`An API version is required. Set version: "${LATEST_VERSION}" in createSenly().`,
		);
	}
	if (isValidVersion(version)) return version;
	throw new SenlyError(
		`Unsupported API version "${version}". This version of Senly serves API version "${LATEST_VERSION}" only. See the Senly upgrade guide before updating options.version to "${LATEST_VERSION}".`,
	);
};
