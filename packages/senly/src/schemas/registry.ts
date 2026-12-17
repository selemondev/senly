import * as SCHEMA_2026_11_26 from "./versions/2026-11-26/api";

type SchemaModule = typeof SCHEMA_2026_11_26;

type SchemaVersionMetadata = {
	releaseDate: string;
	deprecated: boolean;
	sunsetDate: string | null;
};

type InitialSchemaVersionDefinition<Version extends string> =
	SchemaVersionMetadata & {
		version: Version;
		schema: SchemaModule;
	};

type DerivedSchemaVersionDefinition<
	Version extends string,
	Parent extends string,
> = SchemaVersionMetadata & {
	version: Version;
	extends: Parent;
	overrides: Partial<SchemaModule> | (() => Partial<SchemaModule>);
};

type SchemaVersionDefinition<
	Version extends string,
	Parent extends string = never,
> =
	| InitialSchemaVersionDefinition<Version>
	| DerivedSchemaVersionDefinition<Version, Parent>;

type SchemaVersionRegistry = Record<
	string,
	SchemaVersionDefinition<string, string>
>;

const defineInitialSchemaVersion = <Version extends string>(
	definition: InitialSchemaVersionDefinition<Version>,
) => definition;

export const defineSchemaVersion = <
	Version extends string,
	Parent extends string,
>(
	definition: DerivedSchemaVersionDefinition<Version, Parent>,
) => definition;

export const SCHEMA_VERSION_REGISTRY = {
	"2026-11-26": defineInitialSchemaVersion({
		version: "2026-11-26",
		releaseDate: "2026-11-26",
		deprecated: false,
		sunsetDate: null,
		schema: SCHEMA_2026_11_26,
	}),
} as const satisfies SchemaVersionRegistry;

export type RegisteredSchemaVersion = keyof typeof SCHEMA_VERSION_REGISTRY;
export type RegisteredSchemaModule = SchemaModule;

const resolvedSchemaCache = new Map<RegisteredSchemaVersion, SchemaModule>();

const resolveSchemaOverrides = (
	definition: SchemaVersionDefinition<string, string>,
): Partial<SchemaModule> => {
	if (!("overrides" in definition)) {
		return definition.schema;
	}

	return definition.overrides instanceof Function
		? definition.overrides()
		: definition.overrides;
};

export const resolveSchemaVersion = (
	version: RegisteredSchemaVersion,
): SchemaModule => {
	const cached = resolvedSchemaCache.get(version);
	if (cached) {
		return cached;
	}

	// SAFETY: SCHEMA_VERSION_REGISTRY satisfies SchemaVersionRegistry, so every entry is a SchemaVersionDefinition.
	const definition = SCHEMA_VERSION_REGISTRY[
		version
	] as SchemaVersionDefinition<
		RegisteredSchemaVersion,
		RegisteredSchemaVersion
	>;
	if (!definition) {
		throw new Error(`Unknown schema version: ${version}`);
	}

	const resolved =
		"schema" in definition
			? definition.schema
			: {
					...resolveSchemaVersion(definition.extends),
					...resolveSchemaOverrides(definition),
				};

	resolvedSchemaCache.set(version, resolved);
	return resolved;
};
