import * as SCHEMA_2026_11_26 from "./versions/2026-11-26/api";
import * as SCHEMA_2026_12_27 from "./versions/2026-12-27/api";

type SchemaVersionMetadata = {
	releaseDate: string;
	deprecated: boolean;
	sunsetDate: string | null;
};

export const SCHEMA_VERSION_REGISTRY = {
	"2026-11-26": {
		version: "2026-11-26",
		releaseDate: "2026-11-26",
		deprecated: false,
		sunsetDate: null,
		schema: SCHEMA_2026_11_26,
	},
	"2026-12-27": {
		version: "2026-12-27",
		releaseDate: "2026-12-27",
		deprecated: false,
		sunsetDate: null,
		schema: SCHEMA_2026_12_27,
	},
} as const satisfies Record<
	string,
	SchemaVersionMetadata & {
		version: string;
		schema: typeof SCHEMA_2026_11_26 | typeof SCHEMA_2026_12_27;
	}
>;

export type RegisteredSchemaVersion = keyof typeof SCHEMA_VERSION_REGISTRY;
export type RegisteredSchemaModule<
	Version extends RegisteredSchemaVersion = RegisteredSchemaVersion,
> = (typeof SCHEMA_VERSION_REGISTRY)[Version]["schema"];

export const resolveSchemaVersion = <Version extends RegisteredSchemaVersion>(
	version: Version,
): RegisteredSchemaModule<Version> => {
	if (!Object.hasOwn(SCHEMA_VERSION_REGISTRY, version)) {
		throw new Error(`Unknown schema version: ${version}`);
	}
	return SCHEMA_VERSION_REGISTRY[version].schema;
};
