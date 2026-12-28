import { ApiError, SenlyError } from "@senly/errors";
import type { EndpointOptions } from "better-call";
import * as z from "zod";

import * as CURRENT_SCHEMA_MODULE from "../schemas";
import type { RegisteredSchemaModule } from "../schemas/registry";
import {
	resolveSchemaVersion,
	SCHEMA_VERSION_REGISTRY,
} from "../schemas/registry";
import type { ApiVersion } from "./version";
import { API_VERSIONS, isDeprecated, isValidVersion } from "./version";

type RegisteredSchemaName = keyof typeof CURRENT_SCHEMA_MODULE;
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

for (const { schema } of Object.values(SCHEMA_VERSION_REGISTRY)) {
	registerSchemaModule(schema);
}

export const getSchema = <
	Version extends ApiVersion,
	T extends RegisteredSchemaName,
>(
	version: Version,
	schemaName: T,
): RegisteredSchemaModule<Version>[T] => {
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

	const versionSchemas: RegisteredSchemaModule<Version> =
		resolveSchemaVersion(version);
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
	| { kind: "discountDetail" }
	| { kind: "direct"; componentName: string }
	| { kind: "list"; componentName: string };

const inlineResponse = z.object({
	properties: z.object({
		object: z.object({ enum: z.tuple([z.string()]) }),
		currency: z.object({ enum: z.unknown().optional() }).optional(),
		product_ids: z.unknown().optional(),
		price_ids: z.unknown().optional(),
		customer_ids: z.unknown().optional(),
	}),
});
const directRefSchema = z.union([
	z.object({ $ref: z.string() }),
	inlineResponse,
]);
const componentRef = "#/components/schemas/";
const componentName = (schema: z.infer<typeof directRefSchema>) => {
	if ("$ref" in schema) {
		const start = schema.$ref.indexOf(componentRef);
		if (start < 0) return;
		return schema.$ref.slice(start + componentRef.length);
	}
	if (schema.properties.object.enum[0] === "operator_approval")
		return "OperatorApproval";
	if (
		schema.properties.currency?.enum !==
		CURRENT_SCHEMA_MODULE.publishedCurrencySchema.options
	)
		return;
	return toPascalCase(schema.properties.object.enum[0]);
};
const listItemRefSchema = z.object({
	properties: z.object({
		data: z.object({
			items: directRefSchema,
		}),
	}),
});

const getOpenApiResponseTarget = (
	options: EndpointOptions,
	status: number,
): OpenApiResponseSchemaTarget | null => {
	if (status < 200 || status >= 300) return null;
	const response = options.metadata?.openapi?.responses?.[String(status)];
	if (!response) return null;

	const rawSchema = response.content?.["application/json"]?.schema;
	const directParsed = directRefSchema.safeParse(rawSchema);
	const directComponentName = directParsed.success
		? componentName(directParsed.data)
		: undefined;
	if (directComponentName) {
		if (
			directComponentName === "Discount" &&
			directParsed.success &&
			"properties" in directParsed.data
		) {
			const { product_ids, price_ids, customer_ids } =
				directParsed.data.properties;
			if (product_ids && price_ids && customer_ids)
				return { kind: "discountDetail" };
		}
		return { kind: "direct", componentName: directComponentName };
	}

	const listParsed = listItemRefSchema.safeParse(rawSchema);
	const listItemComponentName = listParsed.success
		? componentName(listParsed.data.properties.data.items)
		: undefined;
	if (listItemComponentName) {
		return { kind: "list", componentName: listItemComponentName };
	}

	return null;
};

const discountDetailSchema = (version: ApiVersion) => {
	const { product_ids, price_ids, customer_ids } = getSchema(
		version,
		"discountCreateRequestSchema",
	).shape;
	return getSchema(version, "discountResponseSchema").extend({
		product_ids: product_ids.unwrap(),
		price_ids: price_ids.unwrap(),
		customer_ids: customer_ids.unwrap(),
	});
};

type VersionedResponseSchema =
	| RegisteredSchemaModule[RegisteredSchemaName]
	| ReturnType<typeof discountDetailSchema>;

export const resolveResponseSchemaForVersion = (
	version: ApiVersion,
	options: EndpointOptions,
	status: number,
): VersionedResponseSchema | null => {
	const target = getOpenApiResponseTarget(options, status);
	if (!target) {
		return null;
	}

	if (target.kind === "discountDetail") return discountDetailSchema(version);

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
