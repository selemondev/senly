import { ApiError, SenlyError } from "@senly/errors";
import type { EndpointOptions } from "better-call";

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
		if (typeof value !== "object" && typeof value !== "function") {
			continue;
		}

		schemaExportNameByValue.set(value, name as RegisteredSchemaName);

		if (!name.endsWith("Schema")) {
			continue;
		}

		const exportName = name as RegisteredSchemaName;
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
) => {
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
				.filter((v) => !isDeprecated(v as ApiVersion))
				.join(", ")}`,
		);
	}

	const versionSchemas = resolveSchemaVersion(version);
	if (!versionSchemas) {
		throw new ApiError(
			"The requested schema version doesn't exist",
			"invalid_schema_version",
			400,
			{ version, requested_schema: String(schemaName) },
		);
	}

	const schema = versionSchemas[schemaName];
	if (!schema) {
		throw new ApiError(
			"The requested schema doesn't exist",
			"invalid_schema",
			400,
			{ version, schema: String(schemaName) },
		);
	}

	return schema;
};

export const getSchemaNameForValue = (
	value: unknown,
): RegisteredSchemaName | null => {
	return schemaExportNameByValue.get(value) ?? null;
};

/**
 * Maps an OpenAPI component name (`#/components/schemas/Invoice`) to the schema
 * export that backs it, so a document generator can resolve the component
 * through `getSchema(version, name)`.
 */
export const getSchemaNameForComponent = (
	componentName: string,
): RegisteredSchemaName | null =>
	responseSchemaNameByComponentName.get(componentName) ?? null;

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

		const schema = response.content?.["application/json"]?.schema as
			| {
					$ref?: string;
					properties?: {
						data?: {
							items?: {
								$ref?: string;
							};
						};
					};
			  }
			| undefined;

		const directComponentName = schema?.$ref?.match(
			/#\/components\/schemas\/(.+)$/,
		)?.[1];
		if (directComponentName) {
			return { kind: "direct", componentName: directComponentName };
		}

		const listItemComponentName = schema?.properties?.data?.items?.$ref?.match(
			/#\/components\/schemas\/(.+)$/,
		)?.[1];
		if (listItemComponentName) {
			return { kind: "list", componentName: listItemComponentName };
		}
	}

	return null;
};

export const resolveResponseSchemaForVersion = (
	version: ApiVersion,
	options: EndpointOptions,
) => {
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
