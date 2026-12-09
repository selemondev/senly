import { ApiError, SenlyError } from "@senly/errors";
import type { EndpointOptions } from "better-call";
import * as z from "zod";

import * as CURRENT_SCHEMA_MODULE from "../schemas";
import type { RegisteredSchemaModule } from "../schemas/registry";
import { resolveSchemaVersion } from "../schemas/registry";
import type { ApiVersion } from "./version";
import { API_VERSIONS, isDeprecated, isValidVersion } from "./version";

type RegisteredSchemaName = keyof RegisteredSchemaModule;

const schemaExportNameByValue = new Map<unknown, RegisteredSchemaName>();
const responseSchemaNameByComponentName = new Map<
	string,
	RegisteredSchemaName
>();

const toPascalCase = (value: string): string => {
	return value
		.replace(/^[a-z]/, (char) => char.toUpperCase())
		.replace(/[_-]([a-z])/g, (_, char: string) => char.toUpperCase());
};

const registerSchemaModule = (schemaModule: RegisteredSchemaModule) => {
	for (const [name, value] of Object.entries(schemaModule)) {
		if (!(value instanceof Object)) {
			continue;
		}

		// SAFETY: name comes from Object.entries(schemaModule), which only yields RegisteredSchemaName keys.
		const exportName = name as RegisteredSchemaName;
		schemaExportNameByValue.set(value, exportName);

		if (!name.endsWith("Schema")) {
			continue;
		}

		const baseName = name.slice(0, -"Schema".length);
		const candidates = new Set<string>([toPascalCase(baseName)]);

		if (baseName.endsWith("Response")) {
			candidates.add(toPascalCase(baseName.slice(0, -"Response".length)));
		}

		for (const candidate of candidates) {
			if (!responseSchemaNameByComponentName.has(candidate)) {
				responseSchemaNameByComponentName.set(candidate, exportName);
			}
		}
	}
};

registerSchemaModule(CURRENT_SCHEMA_MODULE);

export const getSchema = <T extends RegisteredSchemaName>(
	version: ApiVersion,
	schemaName: T,
): RegisteredSchemaModule[T] => {
	if (!isValidVersion(version)) {
		throw new SenlyError(
			`Invalid API version: ${version}. Available versions: ${Object.keys(API_VERSIONS).join(", ")}`,
		);
	}

	if (isDeprecated(version)) {
		const sunsetDate = API_VERSIONS[version].sunsetDate;
		throw new SenlyError(
			`API version ${version} is deprecated. This version will be sunset on ${sunsetDate || "unknown date"}. Please use a supported version: ${Object.keys(
				API_VERSIONS,
			)
				.filter((v) => isValidVersion(v) && !isDeprecated(v))
				.join(", ")}`,
		);
	}

	const versionSchemas = resolveSchemaVersion(version);
	if (!versionSchemas) {
		throw new ApiError(
			"The requested schema version doesn't exist",
			"INVALID_SCHEMA_VERSION",
			400,
			{ version, requested_schema: String(schemaName) },
		);
	}

	const schema = versionSchemas[schemaName];
	if (!schema) {
		throw new ApiError(
			"The requested schema doesn't exist",
			"INVALID_SCHEMA",
			400,
			{ version, schema: String(schemaName) },
		);
	}

	return schema;
};

// STRUCTURAL: looks up arbitrary better-call endpoint schema objects by reference identity in the schema registry map.
export const getSchemaNameForValue = (
	value: unknown,
): RegisteredSchemaName | null => {
	return schemaExportNameByValue.get(value) ?? null;
};

export const getSchemaNameForComponent = (
	componentName: string,
): RegisteredSchemaName | null =>
	responseSchemaNameByComponentName.get(componentName) ?? null;

// STRUCTURAL: resolves arbitrary better-call endpoint schema objects by reference identity for a target API version.
export const resolveSchemaValueForVersion = (
	version: ApiVersion,
	value: unknown,
) => {
	const schemaName = getSchemaNameForValue(value);
	if (!schemaName) {
		return value;
	}

	return getSchema(version, schemaName);
};

type OpenApiResponseSchemaTarget =
	| { kind: "direct"; componentName: string }
	| { kind: "list"; componentName: string };

const directRefSchema = z.object({ $ref: z.string() });
const listItemRefSchema = z.object({
	properties: z.object({
		data: z.object({
			items: z.object({
				$ref: z.string(),
			}),
		}),
	}),
});

const getOpenApiResponseTarget = (
	options: EndpointOptions,
): OpenApiResponseSchemaTarget | null => {
	const responses = options.metadata?.openapi?.responses;
	if (!responses) {
		return null;
	}

	for (const [statusCode, response] of Object.entries(responses)) {
		if (!statusCode.startsWith("2")) {
			continue;
		}

		const rawSchema = response.content?.["application/json"]?.schema;
		const directParsed = directRefSchema.safeParse(rawSchema);
		const directComponentName = directParsed.success
			? directParsed.data.$ref.match(/#\/components\/schemas\/(.+)$/)?.[1]
			: undefined;
		if (directComponentName) {
			return { kind: "direct", componentName: directComponentName };
		}

		const listParsed = listItemRefSchema.safeParse(rawSchema);
		const listItemComponentName = listParsed.success
			? listParsed.data.properties.data.items.$ref.match(
					/#\/components\/schemas\/(.+)$/,
				)?.[1]
			: undefined;
		if (listItemComponentName) {
			return { kind: "list", componentName: listItemComponentName };
		}
	}

	return null;
};

export const resolveResponseSchemaForVersion = (
	version: ApiVersion,
	options: EndpointOptions,
): RegisteredSchemaModule[RegisteredSchemaName] | null => {
	const target = getOpenApiResponseTarget(options);
	if (!target) {
		return null;
	}

	const schemaName = responseSchemaNameByComponentName.get(
		target.kind === "list"
			? `${target.componentName}ListResponse`
			: target.componentName,
	);
	if (!schemaName) {
		return null;
	}

	return getSchema(version, schemaName);
};
