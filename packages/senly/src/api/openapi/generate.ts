import { SenlyError } from "@senly/errors";
import { EventsEnum, WebHookTrigger } from "@senly/shared";
import { SENLY_HEADERS, STANDARD_HEADERS } from "@senly/webhooks";
import * as z from "zod";

import {
	webhookCappedListOf,
	webhookEventDataSchemaFor,
	webhookEventSchemaFor,
} from "../../schemas";
import type { PaymentContext } from "../../types/context";
import type { SenlyOptions } from "../../types/init";
import {
	getSchema,
	getSchemaNameForComponent,
	getSchemaNameForValue,
} from "../../utils/schemas";
import type { ApiVersion } from "../../utils/version";
import {
	API_VERSIONS,
	DEFAULT_VERSION,
	isValidVersion,
	LATEST_VERSION,
} from "../../utils/version";
import {
	commonHeaders,
	endingBeforeDescription,
	limitDescription,
	startingAfterDescription,
} from "../constant";
import { getRouterEndpoints } from "../index";
import { isHiddenFromReference } from "../reference-visibility";
import { publicIdExample } from "../utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
	validationErrorProperties,
} from "../utils/openapi-responses";

export type OpenApiTag = {
	name: string;
	description?: string;
};

export type OpenApiDocument = {
	openapi: "3.1.0";
	info: {
		title: string;
		version: string;
		description: string;
		"x-senly-api-version": string;
	};
	servers: { url: string }[];
	tags: OpenApiTag[];
	paths: Record<string, unknown>;
	webhooks: Record<string, OpenApiWebhook>;
	components: { schemas: Record<string, unknown> };
};

interface OpenApiWebhookOperation {
	operationId: string;
	summary: string;
	tags: string[];
	parameters: OpenApiParameter[];
	requestBody: {
		required: true;
		content: { "application/json": { schema: JsonRecord } };
	};
	responses: typeof WEBHOOK_RESPONSES;
}

export interface OpenApiWebhook {
	post: OpenApiWebhookOperation;
}

export type BuildOpenApiDocumentInput<
	Options extends SenlyOptions = SenlyOptions,
> = {
	ctx: PaymentContext<Options>;
	version?: string;
	serverUrl?: string;
};

type JsonRecord = Record<string, unknown>;

type RegisteredSchemaName = Parameters<typeof getSchema>[1];

const METHOD_ORDER = [
	"get",
	"post",
	"put",
	"patch",
	"delete",
	"head",
	"options",
	"trace",
] as const;

const OPENAPI_METHODS: Record<string, true> = {
	get: true,
	post: true,
	put: true,
	patch: true,
	delete: true,
	head: true,
	options: true,
	trace: true,
};

const WILDCARD_METHODS = ["get", "post", "put", "patch", "delete"] as const;

const COMPONENT_REF_PREFIX = "#/components/schemas/";

const TAG_DISPLAY_NAMES: Record<string, string> = {
	checkout: "Checkout Sessions",
	invoice_line_items: "Invoice Items",
};

const REQUEST_SCHEMA_PATTERN =
	/(?:Request|Create|Update|Retrieve|Delete|List|Query)Schema$/;

const JSON_MEDIA_TYPE = "application/json";

const BODYLESS_METHODS: Record<string, true> = {
	get: true,
	head: true,
	options: true,
	trace: true,
};

const isRecord = (value: unknown): value is JsonRecord =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const toPascalCase = (value: string): string =>
	value
		.replace(/^[a-z]/, (char) => char.toUpperCase())
		.replace(/[_-]([a-z0-9])/g, (_, char: string) => char.toUpperCase());

type PathTemplate = {
	template: string;
	params: string[];
};

const nextWildcardName = (used: string[], base: string): string => {
	if (!used.includes(base)) {
		return base;
	}

	let index = 2;
	while (used.includes(`${base}${index}`)) {
		index += 1;
	}

	return `${base}${index}`;
};

export const toOpenApiPathTemplate = (path: string): PathTemplate => {
	const params: string[] = [];
	const segments = path.split("/").map((segment) => {
		if (segment.startsWith("**:") && segment.length > 3) {
			const name = segment.slice(3);
			params.push(name);
			return `{${name}}`;
		}

		if (segment.startsWith("*:") && segment.length > 2) {
			const name = segment.slice(2);
			params.push(name);
			return `{${name}}`;
		}

		if (segment === "**") {
			const name = nextWildcardName(params, "path");
			params.push(name);
			return `{${name}}`;
		}

		if (segment === "*") {
			const name = nextWildcardName(params, "wildcard");
			params.push(name);
			return `{${name}}`;
		}

		if (segment.startsWith(":") && segment.length > 1) {
			const name = segment.slice(1);
			params.push(name);
			return `{${name}}`;
		}

		return segment;
	});

	return { template: segments.join("/"), params };
};

type DocumentedEndpoint = {
	key: string;
	path: string;
	methods: string[];
	operationId: string | null;
	serverOnly: boolean;
	openapi: JsonRecord;
	body: unknown;
	bodySchemaName: string | null;
	params: unknown;
	query: unknown;
	querySchemaName: string | null;
};

// STRUCTURAL: `method` comes from the router's untyped runtime options, so it is normalized, not trusted.
const readMethods = (value: unknown): string[] => {
	const declared = Array.isArray(value) ? value : [value];
	const methods: string[] = [];

	for (const entry of declared) {
		if (typeof entry !== "string") {
			continue;
		}

		if (entry === "*") {
			for (const method of WILDCARD_METHODS) {
				if (!methods.includes(method)) {
					methods.push(method);
				}
			}
			continue;
		}

		const method = entry.toLowerCase();
		if (OPENAPI_METHODS[method] && !methods.includes(method)) {
			methods.push(method);
		}
	}

	return METHOD_ORDER.filter((method) => methods.includes(method));
};

// STRUCTURAL: flat-map entries are untyped router objects; endpoints are callable, so functions pass.
const readEndpoint = (
	key: string,
	value: unknown,
): DocumentedEndpoint | null => {
	if (
		value === null ||
		(typeof value !== "object" && typeof value !== "function")
	) {
		return null;
	}

	if (!("path" in value) || !("options" in value)) {
		return null;
	}

	const path = value.path;
	const options = value.options;
	if (typeof path !== "string" || !path.startsWith("/") || !isRecord(options)) {
		return null;
	}

	const metadata = isRecord(options.metadata) ? options.metadata : {};
	if (isHiddenFromReference(metadata)) {
		return null;
	}

	const methods = readMethods(options.method);
	if (methods.length === 0) {
		return null;
	}

	const openapi = isRecord(metadata.openapi) ? metadata.openapi : {};
	const senly = isRecord(metadata.senly) ? metadata.senly : {};
	const topLevelOperationId =
		typeof options.operationId === "string" ? options.operationId : null;
	const metadataOperationId =
		typeof openapi.operationId === "string" ? openapi.operationId : null;

	return {
		key,
		path,
		methods,
		operationId: topLevelOperationId ?? metadataOperationId,
		serverOnly: metadata.SERVER_ONLY === true,
		openapi,
		body: options.body,
		bodySchemaName:
			typeof senly.bodySchemaName === "string" ? senly.bodySchemaName : null,
		params: options.params,
		query: options.query,
		querySchemaName:
			typeof senly.querySchemaName === "string" ? senly.querySchemaName : null,
	};
};

const slugifyOperationId = (method: string, template: string): string => {
	const path = template
		.replace(/\{([^}]+)\}/g, "by_$1")
		.split("/")
		.filter((segment) => segment.length > 0)
		.join("_")
		.replace(/[^a-zA-Z0-9_]/g, "_");

	return path.length > 0 ? `${method}_${path}` : method;
};

const QUERY_PARAMETER_DESCRIPTIONS = new Map([
	["limit", limitDescription],
	["starting_after", startingAfterDescription],
	["ending_before", endingBeforeDescription],
]);

const parameterSchemaDocs = z.object({
	description: z.string().optional().catch(undefined),
});

const patternDocs = z.object({ pattern: z.string() });

type OpenApiParameter = {
	name: string;
	in: "path" | "query" | "header";
	required: boolean;
	schema: object;
	description?: string;
};

const toParameter = (
	name: string,
	location: "path" | "query",
	required: boolean,
	schema: JsonRecord = { type: "string" },
): OpenApiParameter => {
	const { description } = parameterSchemaDocs.parse(schema);
	const { description: _description, ...parameterSchema } = schema;
	const text =
		description ??
		(location === "query" ? QUERY_PARAMETER_DESCRIPTIONS.get(name) : undefined);
	const parameter: OpenApiParameter = {
		name,
		in: location,
		required,
		schema: parameterSchema,
	};
	if (text !== undefined) {
		parameter.description = text;
	}
	return parameter;
};

const buildQueryParameters = (schema: z.ZodType): OpenApiParameter[] => {
	const converted = toJsonSchema(schema, "input");
	const properties = isRecord(converted?.properties)
		? converted.properties
		: {};
	const required = Array.isArray(converted?.required) ? converted.required : [];
	return Object.entries(properties).flatMap(([name, property]) =>
		isRecord(property)
			? [toParameter(name, "query", required.includes(name), property)]
			: [],
	);
};

const parameterKey = (parameter: JsonRecord): string =>
	`${String(parameter.in)}:${String(parameter.name)}`;

// STRUCTURAL: the `parameters` overlay is author-supplied OpenAPI JSON with no declared shape.
const buildParameters = (
	openapi: JsonRecord,
	pathParams: string[],
	paramSchemas: Record<string, JsonRecord>,
	queryParameters: OpenApiParameter[],
): unknown[] | null => {
	const generated = [
		...pathParams.map((name) =>
			toParameter(name, "path", true, paramSchemas[name]),
		),
		...queryParameters,
	];
	const generatedKeys = new Set(generated.map(parameterKey));
	const overlays = new Map<string, JsonRecord>();
	const declared: unknown[] = [];
	for (const parameter of Array.isArray(openapi.parameters)
		? structuredClone(openapi.parameters)
		: []) {
		if (isRecord(parameter) && generatedKeys.has(parameterKey(parameter))) {
			overlays.set(parameterKey(parameter), parameter);
		} else {
			declared.push(parameter);
		}
	}

	const documented = [
		...generated.map((parameter) => {
			const overlay = overlays.get(parameterKey(parameter));
			if (!overlay) return parameter;
			const unvalidatedPath =
				parameter.in === "path" && !paramSchemas[String(parameter.name)];
			return {
				...parameter,
				...overlay,
				schema:
					unvalidatedPath && overlay.schema ? overlay.schema : parameter.schema,
			};
		}),
		...declared,
	];

	return documented.length === 0 ? null : documented;
};

const readTags = (openapi: JsonRecord, template: string): string[] => {
	const declared = Array.isArray(openapi.tags)
		? openapi.tags.filter(
				(tag): tag is string => typeof tag === "string" && tag.length > 0,
			)
		: [];

	if (declared.length > 0) {
		return declared;
	}

	const segment = (template.split("/").find((part) => part.length > 0) ?? "")
		.replace(/[{}]/g, "")
		.trim();
	const derived =
		TAG_DISPLAY_NAMES[segment] ??
		segment
			.split(/[-_]+/)
			.filter((word) => word.length > 0)
			.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
			.join(" ");

	return derived.length > 0 ? [derived] : [];
};

// STRUCTURAL: walks a generated JSON Schema document of arbitrary depth with no node types.
const collectRefs = (node: unknown, out: Set<string>) => {
	if (Array.isArray(node)) {
		for (const item of node) {
			collectRefs(item, out);
		}
		return;
	}

	if (!isRecord(node)) {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "$ref" && typeof value === "string") {
			out.add(value);
			continue;
		}

		collectRefs(value, out);
	}
};

// STRUCTURAL: rebuilds the same untyped JSON Schema document with renamed `$ref`s.
const rewriteRefs = (
	node: unknown,
	renames: Record<string, string>,
): unknown => {
	if (Array.isArray(node)) {
		return node.map((item) => rewriteRefs(item, renames));
	}

	if (!isRecord(node)) {
		return node;
	}

	const result: JsonRecord = {};
	for (const [key, value] of Object.entries(node)) {
		if (key === "$ref" && typeof value === "string") {
			result[key] = renames[value] ?? value;
			continue;
		}

		result[key] = rewriteRefs(value, renames);
	}

	return result;
};

const hoistDefs = (
	componentName: string,
	schema: JsonRecord,
): Record<string, unknown> => {
	const { $defs, ...rest } = schema;
	const renames: Record<string, string> = {
		"#": `${COMPONENT_REF_PREFIX}${componentName}`,
	};

	if (!isRecord($defs)) {
		return {
			[componentName]: rewriteRefs(rest, renames),
		};
	}

	const defNames: Record<string, string> = {};
	for (const defKey of Object.keys($defs)) {
		const defName = `${componentName}${toPascalCase(defKey.replace(/^_+/, ""))}`;
		defNames[defKey] = defName;
		renames[`#/$defs/${defKey}`] = `${COMPONENT_REF_PREFIX}${defName}`;
	}

	const hoisted: Record<string, unknown> = {
		[componentName]: rewriteRefs(rest, renames),
	};

	for (const [defKey, defSchema] of Object.entries($defs)) {
		const defName = defNames[defKey];
		if (!defName) {
			continue;
		}

		hoisted[defName] = rewriteRefs(defSchema, renames);
	}

	return hoisted;
};

const COMPUTED_DEFAULT = "x-senly-computed-default";

// STRUCTURAL: walks the untyped JSON Schema document to drop the marker and its computed default.
const dropComputedDefaults = (node: unknown): unknown => {
	if (Array.isArray(node)) {
		return node.map(dropComputedDefaults);
	}

	if (!isRecord(node)) {
		return node;
	}

	const computed = node[COMPUTED_DEFAULT] === true;
	const result: JsonRecord = {};
	for (const [key, value] of Object.entries(node)) {
		if (key === COMPUTED_DEFAULT || (computed && key === "default")) {
			continue;
		}

		result[key] = dropComputedDefaults(value);
	}

	return result;
};

const toJsonSchema = (
	schema: z.core.$ZodType,
	io: "input" | "output",
): JsonRecord | null => {
	const converted = z.toJSONSchema(schema, {
		io,
		unrepresentable: "any",
		cycles: "ref",
		reused: "inline",
		override: ({ zodSchema, jsonSchema }) => {
			const docs = patternDocs.safeParse(jsonSchema);
			if (io === "input" && docs.success && jsonSchema.example === undefined) {
				const example = publicIdExample(docs.data.pattern);
				if (example) {
					jsonSchema.example = example;
				}
			}

			const def = zodSchema._zod.def;
			if (def.type !== "default" && def.type !== "prefault") {
				return;
			}

			const value: unknown = def.defaultValue;
			if (
				value instanceof Date ||
				JSON.stringify(value) !== JSON.stringify(def.defaultValue)
			) {
				jsonSchema[COMPUTED_DEFAULT] = true;
				return;
			}

			if (def.type === "default") {
				jsonSchema.default = value;
			}
		},
	});

	const normalized = dropComputedDefaults(converted);
	return isRecord(normalized) ? normalized : null;
};

/** Returns the version's named schema, or `null` for a deprecated version or missing export. */
export const readVersionedSchema = (
	version: ApiVersion,
	schemaName: RegisteredSchemaName,
): z.ZodType | null => {
	let schema: unknown;
	try {
		schema = getSchema(version, schemaName);
	} catch {
		return null;
	}

	return schema instanceof z.ZodType ? schema : null;
};

const buildPathParamSchemas = (
	version: ApiVersion,
	value: unknown,
): Record<string, JsonRecord> => {
	const schemaName = getSchemaNameForValue(value);
	const schema = schemaName ? readVersionedSchema(version, schemaName) : value;
	if (!(schema instanceof z.ZodObject)) {
		return {};
	}

	const schemas: Record<string, JsonRecord> = {};
	for (const [name, field] of Object.entries(schema.shape)) {
		const converted = toJsonSchema(field, "input");
		if (converted) {
			const { $schema: _dialect, ...parameterSchema } = converted;
			schemas[name] = parameterSchema;
		}
	}

	return schemas;
};

const resolveComponent = (
	version: ApiVersion,
	componentName: string,
	requestComponents: Set<string>,
): Record<string, unknown> | null => {
	const schemaName = getSchemaNameForComponent(componentName);
	if (!schemaName) {
		return null;
	}

	const schema = readVersionedSchema(version, schemaName);
	if (!schema) {
		return null;
	}

	const converted = toJsonSchema(
		schema,
		REQUEST_SCHEMA_PATTERN.test(schemaName) ||
			requestComponents.has(componentName)
			? "input"
			: "output",
	);
	if (!converted) {
		return null;
	}

	return hoistDefs(componentName, converted);
};

const componentNameFromRef = (ref: string): string | null =>
	ref.startsWith(COMPONENT_REF_PREFIX)
		? ref.slice(COMPONENT_REF_PREFIX.length)
		: null;

const componentNameForRequestSchema = (schemaName: string): string | null => {
	const componentName = toPascalCase(schemaName.replace(/Schema$/, ""));
	return getSchemaNameForComponent(componentName) === schemaName
		? componentName
		: null;
};

const buildRequestBody = (
	version: ApiVersion,
	endpoint: DocumentedEndpoint,
	requestComponents: Set<string>,
): JsonRecord | null => {
	const schemaName = endpoint.bodySchemaName;
	let schema: z.ZodType | null = null;
	let componentName: string | null = null;

	if (schemaName) {
		// SAFETY: `bodySchemaName` comes from `getSchemaNameForValue`; better-call's metadata widens it to `string`.
		const registeredName = schemaName as RegisteredSchemaName;
		schema = readVersionedSchema(version, registeredName);
		componentName = componentNameForRequestSchema(registeredName);
	} else if (endpoint.body instanceof z.ZodType) {
		schema = endpoint.body;
	}

	if (!schema) {
		return null;
	}

	if (componentName) {
		requestComponents.add(componentName);
	}

	const converted = componentName
		? { $ref: `${COMPONENT_REF_PREFIX}${componentName}` }
		: toJsonSchema(schema, "input");
	if (!converted) {
		return null;
	}

	const requestBody: JsonRecord = {};
	if (!schema.safeParse(undefined).success) {
		requestBody.required = true;
	}

	const example = endpoint.openapi.requestBodyExample;
	requestBody.content = {
		[JSON_MEDIA_TYPE]:
			example === undefined
				? { schema: converted }
				: { schema: converted, example: structuredClone(example) },
	};
	return requestBody;
};

const SHARED_RESPONSES = {
	"403": originForbiddenResponse,
	"429": rateLimitResponse,
	"500": internalErrorResponse,
	"503": serviceUnavailableResponse,
};

type ValidatedInputs = {
	path: boolean;
	query: boolean;
	body: boolean;
	cursor: boolean;
};

const describeInvalidInputs = (inputs: ValidatedInputs): string => {
	const names = [
		...(inputs.path ? ["path parameter"] : []),
		...(inputs.query ? ["query parameter"] : []),
		...(inputs.body ? ["request body"] : []),
	];
	const last = names.pop();
	return names.length === 0
		? `Invalid ${last}`
		: `Invalid ${names.join(", ")} or ${last}`;
};

// STRUCTURAL: `responses` is author-supplied OpenAPI JSON; the 400 is read through optional nesting.
const documentInvalidRequest = (
	responses: JsonRecord,
	inputs: ValidatedInputs,
) => {
	if (!inputs.path && !inputs.query && !inputs.body) return;

	const codes = [
		"VALIDATION_ERROR",
		...(inputs.body ? ["INVALID_JSON"] : []),
		...(inputs.cursor ? ["INVALID_CURSOR"] : []),
	];
	const documented = responses["400"];
	if (!isRecord(documented)) {
		responses["400"] = {
			description: describeInvalidInputs(inputs),
			headers: { ...commonHeaders },
			content: {
				[JSON_MEDIA_TYPE]: {
					schema: errorSchema("invalid_request_error", codes, {
						includeParam: true,
					}),
				},
			},
		};
		return;
	}

	const content = documented.content;
	const media = isRecord(content) ? content[JSON_MEDIA_TYPE] : undefined;
	const schema = isRecord(media) ? media.schema : undefined;
	const properties = isRecord(schema) ? schema.properties : undefined;
	const error = isRecord(properties) ? properties.error : undefined;
	const errorProperties = isRecord(error) ? error.properties : undefined;
	const code = isRecord(errorProperties) ? errorProperties.code : undefined;
	if (!isRecord(errorProperties) || !isRecord(code)) return;
	if (!Array.isArray(code.enum)) return;

	const documentedCodes: unknown[] = code.enum;
	code.enum = [
		...documentedCodes,
		...codes.filter((value) => !documentedCodes.includes(value)),
	];
	for (const [name, schema] of Object.entries(validationErrorProperties)) {
		errorProperties[name] ??= structuredClone(schema);
	}
};

const buildResponses = (
	declared: JsonRecord | null,
	inputs: ValidatedInputs,
	takesBody: boolean,
) => {
	const responses: JsonRecord = declared
		? structuredClone(declared)
		: { "200": { description: "Successful response" } };
	documentInvalidRequest(responses, inputs);
	if (takesBody) {
		responses["415"] ??= structuredClone(unsupportedMediaTypeResponse);
	}
	for (const [status, response] of Object.entries(SHARED_RESPONSES)) {
		responses[status] ??= structuredClone(response);
	}

	const sorted: JsonRecord = {};
	for (const status of Object.keys(responses).sort(
		(left, right) => Number(left) - Number(right),
	)) {
		sorted[status] = responses[status];
	}
	return sorted;
};

const WEBHOOKS_TAG = "Webhook Events";

const WEBHOOK_HEADER_PARAMETERS: OpenApiParameter[] = [
	{
		name: STANDARD_HEADERS.ID,
		in: "header",
		required: true,
		description:
			"Delivery id (`whd_…`), the same in every attempt and replay of this delivery to this endpoint. The body's `id` is the same in every delivery of one event.",
		schema: { type: "string" },
	},
	{
		name: STANDARD_HEADERS.TIMESTAMP,
		in: "header",
		required: true,
		description: "Unix time in seconds when Senly signed this attempt.",
		schema: { type: "string", pattern: "^[0-9]+$" },
	},
	{
		name: STANDARD_HEADERS.SIGNATURE,
		in: "header",
		required: true,
		description:
			"Space-separated `v1,<base64>` HMAC-SHA256 signatures of `<webhook-id>.<webhook-timestamp>.<raw body>`, one for each active signing secret.",
		schema: { type: "string" },
	},
	{
		name: SENLY_HEADERS.EVENT_TYPE,
		in: "header",
		required: false,
		description: "The event type. Equal to `type` in the body.",
		schema: { type: "string" },
	},
	{
		name: SENLY_HEADERS.API_VERSION,
		in: "header",
		required: false,
		description: "The API version that shaped this payload.",
		schema: { type: "string" },
	},
	{
		name: SENLY_HEADERS.TRIGGER,
		in: "header",
		required: false,
		description:
			"What started this attempt: the event itself, a manual resend, or a retry.",
		schema: { type: "string", enum: Object.values(WebHookTrigger) },
	},
	{
		name: SENLY_HEADERS.ATTEMPT,
		in: "header",
		required: false,
		description: "The attempt number of this delivery.",
		schema: { type: "string", pattern: "^[0-9]+$" },
	},
	{
		name: SENLY_HEADERS.ENDPOINT_ID,
		in: "header",
		required: false,
		description: "The webhook endpoint (`we_…`) that receives this delivery.",
		schema: { type: "string" },
	},
];

const WEBHOOK_RESPONSES = {
	"2XX": {
		description:
			"Any 2XX status marks the delivery as succeeded. Other statuses and timeouts fail the attempt and Senly retries it; 410 disables the endpoint.",
	},
};

const WEBHOOK_DATA_DESCRIPTION =
	"The event's data. A thin endpoint (`event_shape: thin`) receives no `data` when the event names an object in `object_type` and `object_id`.";

const withoutDialect = (schema: JsonRecord | null): JsonRecord => {
	if (!schema) {
		return {};
	}

	const { $schema: _dialect, ...rest } = schema;
	return rest;
};

const responseComponentRef = (field: z.core.$ZodType): string | null => {
	const schemaName = getSchemaNameForValue(field);
	if (!schemaName || REQUEST_SCHEMA_PATTERN.test(schemaName)) {
		return null;
	}

	const fullName = toPascalCase(schemaName.replace(/Schema$/, ""));
	for (const componentName of [fullName.replace(/Response$/, ""), fullName]) {
		if (getSchemaNameForComponent(componentName) === schemaName) {
			return `${COMPONENT_REF_PREFIX}${componentName}`;
		}
	}

	return null;
};

const webhookComponentName = (type: string, key: string): string =>
	`Webhook${toPascalCase(`${type}_${key}`.replace(/[^a-zA-Z0-9]/g, "_"))}`;

const inlineWebhookSchema = (
	schema: z.core.$ZodType,
	componentName: string,
	hoisted: JsonRecord,
) => {
	const converted = withoutDialect(toJsonSchema(schema, "output"));
	const refs = new Set<string>();
	collectRefs(converted, refs);
	if ([...refs].every((ref) => ref.startsWith(COMPONENT_REF_PREFIX))) {
		return converted;
	}

	Object.assign(hoisted, hoistDefs(componentName, converted));
	return { $ref: `${COMPONENT_REF_PREFIX}${componentName}` };
};

const buildWebhookDataSchema = (
	type: string,
	dataSchema: z.ZodType | null,
	hoisted: JsonRecord,
) => {
	if (!dataSchema) {
		return { type: "object" };
	}

	const capped = webhookEventDataSchemaFor(dataSchema);
	if (
		!(dataSchema instanceof z.ZodObject) ||
		!(capped instanceof z.ZodObject)
	) {
		return inlineWebhookSchema(
			capped,
			webhookComponentName(type, "data"),
			hoisted,
		);
	}

	const properties: JsonRecord = {};
	const required: string[] = [];
	for (const [key, field] of Object.entries(dataSchema.shape)) {
		const ref = responseComponentRef(field);
		const list = webhookCappedListOf(key, field);
		if (ref && list) {
			const flag = `has_more_${list}`;
			properties[key] = {
				allOf: [
					{ $ref: ref },
					{
						type: "object",
						properties: { [flag]: { type: "boolean" } },
						required: [flag],
					},
				],
			};
		} else if (ref) {
			properties[key] = { $ref: ref };
		} else {
			properties[key] = inlineWebhookSchema(
				capped.shape[key],
				webhookComponentName(type, key),
				hoisted,
			);
		}

		if (field._zod.optout !== "optional") {
			required.push(key);
		}
	}

	const catchall = dataSchema._zod.def.catchall;
	return {
		type: "object",
		properties,
		required,
		additionalProperties:
			catchall && !(catchall instanceof z.ZodNever)
				? inlineWebhookSchema(
						catchall,
						webhookComponentName(type, "additional_properties"),
						hoisted,
					)
				: false,
	};
};

const buildWebhookEnvelopeSchema = (
	type: string,
	dataSchema: z.ZodType | null,
	hoisted: JsonRecord,
) => {
	const envelope = withoutDialect(
		toJsonSchema(
			webhookEventSchemaFor(type, z.object({}), { thin: true }),
			"output",
		),
	);
	if (isRecord(envelope.properties)) {
		envelope.properties.data = {
			description: WEBHOOK_DATA_DESCRIPTION,
			...buildWebhookDataSchema(type, dataSchema, hoisted),
		};
		envelope.required = [
			...(Array.isArray(envelope.required) ? envelope.required : []),
			"data",
		];
	}
	return envelope;
};

const webhookOperationId = (type: string): string =>
	`webhook_${type.replace(/[^a-zA-Z0-9]/g, "_")}`;

const buildWebhooks = <Options extends SenlyOptions>(
	version: ApiVersion,
	ctx: PaymentContext<Options>,
	operationIds: Record<string, string>,
) => {
	const coreEventData = readVersionedSchema(version, "eventDataResponseSchema");
	const sources = new Map<string, z.ZodType | null>();
	for (const type of Object.values(EventsEnum)) {
		const dataSchema =
			coreEventData instanceof z.ZodObject
				? coreEventData.shape[type]
				: undefined;
		sources.set(type, dataSchema instanceof z.ZodType ? dataSchema : null);
	}

	for (const plugin of ctx.plugins) {
		for (const event of Object.values(plugin.events ?? {})) {
			if (event.webhook) {
				sources.set(
					event.name,
					event.schema instanceof z.ZodType ? event.schema : null,
				);
			}
		}
	}

	const webhooks: Record<string, OpenApiWebhook> = {};
	const hoisted: JsonRecord = {};
	for (const [type, dataSchema] of [...sources].sort(([left], [right]) =>
		left.localeCompare(right),
	)) {
		const operationId = webhookOperationId(type);
		const owner = operationIds[operationId];
		if (owner) {
			throw new SenlyError(
				`Duplicate OpenAPI operationId "${operationId}": declared by both "${owner}" and the "${type}" webhook. operationIds must be unique.`,
			);
		}
		operationIds[operationId] = `webhook ${type}`;

		webhooks[type] = {
			post: {
				operationId,
				summary: type,
				tags: [WEBHOOKS_TAG],
				parameters: structuredClone(WEBHOOK_HEADER_PARAMETERS),
				requestBody: {
					required: true,
					content: {
						[JSON_MEDIA_TYPE]: {
							schema: buildWebhookEnvelopeSchema(type, dataSchema, hoisted),
						},
					},
				},
				responses: structuredClone(WEBHOOK_RESPONSES),
			},
		};
	}

	return { webhooks, hoisted };
};

const buildComponentSchemas = (
	version: ApiVersion,
	roots: unknown[],
	requestComponents: Set<string>,
	hoisted: JsonRecord,
): Record<string, unknown> => {
	const seeds = new Set<string>();
	collectRefs(roots, seeds);
	collectRefs(hoisted, seeds);

	const pending: string[] = [];
	for (const ref of seeds) {
		const name = componentNameFromRef(ref);
		if (name) {
			pending.push(name);
		}
	}

	const resolved: Record<string, unknown> = {};
	const visited = new Set<string>();
	for (const [name, schema] of Object.entries(hoisted)) {
		resolved[name] = schema;
		visited.add(name);
	}

	while (pending.length > 0) {
		const componentName = pending.shift();
		if (!componentName || visited.has(componentName)) {
			continue;
		}

		visited.add(componentName);
		const component = resolveComponent(
			version,
			componentName,
			requestComponents,
		);
		if (!component) {
			continue;
		}

		const nested = new Set<string>();
		for (const [name, schema] of Object.entries(component)) {
			resolved[name] = schema;
			visited.add(name);
			collectRefs(schema, nested);
		}

		for (const ref of nested) {
			const nestedName = componentNameFromRef(ref);
			if (nestedName && !visited.has(nestedName)) {
				pending.push(nestedName);
			}
		}
	}

	const sorted: Record<string, unknown> = {};
	for (const name of Object.keys(resolved).sort((left, right) =>
		left.localeCompare(right),
	)) {
		sorted[name] = resolved[name];
	}

	return sorted;
};

/** Throws on any `$ref` without an emitted component. */
export const assertNoDanglingRefs = (document: OpenApiDocument) => {
	const refs = new Set<string>();
	collectRefs(document.paths, refs);
	collectRefs(document.webhooks, refs);
	collectRefs(document.components.schemas, refs);

	const unsupported: string[] = [];
	const missing: string[] = [];

	for (const ref of refs) {
		const componentName = componentNameFromRef(ref);
		if (!componentName) {
			unsupported.push(ref);
			continue;
		}

		if (!(componentName in document.components.schemas)) {
			missing.push(componentName);
		}
	}

	if (unsupported.length > 0) {
		throw new SenlyError(
			`OpenAPI document contains $ref targets outside "${COMPONENT_REF_PREFIX}": ${unsupported
				.sort((left, right) => left.localeCompare(right))
				.join(", ")}`,
		);
	}

	if (missing.length > 0) {
		throw new SenlyError(
			`OpenAPI document has dangling $ref targets; no component schema was generated for: ${[
				...new Set(missing),
			]
				.sort((left, right) => left.localeCompare(right))
				.join(", ")}`,
		);
	}
};

const resolveVersion = (requested: string | undefined): ApiVersion => {
	const version = requested ?? DEFAULT_VERSION;
	if (!isValidVersion(version)) {
		throw new SenlyError(
			`Invalid API version: ${version}. Available versions: ${Object.keys(
				API_VERSIONS,
			).join(", ")}`,
		);
	}

	return version;
};

const resolveServerUrl = <Options extends SenlyOptions>(
	ctx: PaymentContext<Options>,
	serverUrl: string | undefined,
): string => {
	if (serverUrl) {
		return serverUrl;
	}

	if (ctx.baseURL) {
		return ctx.baseURL;
	}

	const origin = ctx.options.baseURL ?? "";
	const basePath = ctx.options.basePath ?? "";
	return `${origin}${basePath}` || "/";
};

type ApiVersionSummary = { deprecated: boolean };

/** Lists the API versions that are not deprecated. */
export const listApiVersions = (
	registry: Record<string, ApiVersionSummary> = API_VERSIONS,
): { versions: string[]; current: string } => {
	const versions = Object.keys(registry)
		.filter((version) => registry[version]?.deprecated !== true)
		.sort((left, right) => left.localeCompare(right));

	return { versions, current: versions.at(-1) ?? LATEST_VERSION };
};

export const buildOpenApiDocument = async <Options extends SenlyOptions>(
	input: BuildOpenApiDocumentInput<Options>,
): Promise<OpenApiDocument> => {
	const { ctx, serverUrl } = input;
	const version = resolveVersion(input.version ?? ctx.options.version);
	const endpoints = getRouterEndpoints(ctx);

	const paths: Record<string, JsonRecord> = {};
	const operationIds: Record<string, string> = {};
	const tagNames = new Set<string>();
	const requestComponents = new Set<string>();

	for (const [key, value] of Object.entries(endpoints)) {
		const endpoint = readEndpoint(key, value);
		if (!endpoint) {
			continue;
		}

		const { template, params } = toOpenApiPathTemplate(endpoint.path);
		const pathItem = paths[template] ?? {};
		paths[template] = pathItem;

		const requestBody = buildRequestBody(version, endpoint, requestComponents);
		const querySchema = endpoint.querySchemaName
			? // SAFETY: `querySchemaName` comes from `getSchemaNameForValue`; better-call's metadata widens it to `string`.
				readVersionedSchema(
					version,
					endpoint.querySchemaName as RegisteredSchemaName,
				)
			: endpoint.query;
		const pathParamSchemas = buildPathParamSchemas(version, endpoint.params);
		const queryParameters =
			querySchema instanceof z.ZodType ? buildQueryParameters(querySchema) : [];
		const parameters = buildParameters(
			endpoint.openapi,
			params,
			pathParamSchemas,
			queryParameters,
		);
		const takesCursor = queryParameters.some(
			(parameter) =>
				parameter.name === "starting_after" ||
				parameter.name === "ending_before",
		);
		const tags = readTags(endpoint.openapi, template);
		for (const tag of tags) {
			tagNames.add(tag);
		}

		for (const method of endpoint.methods) {
			const baseOperationId =
				endpoint.operationId ?? slugifyOperationId(method, template);
			const operationId =
				endpoint.methods.length > 1
					? `${baseOperationId}_${method}`
					: baseOperationId;

			const owner = operationIds[operationId];
			if (owner) {
				throw new SenlyError(
					`Duplicate OpenAPI operationId "${operationId}": declared by both "${owner}" and "${endpoint.key}" (${method.toUpperCase()} ${template}). operationIds must be unique.`,
				);
			}
			operationIds[operationId] = endpoint.key;

			const operation: JsonRecord = { operationId, tags };
			if (endpoint.serverOnly) {
				operation["x-senly-server-only"] = true;
			}

			if (typeof endpoint.openapi.summary === "string") {
				operation.summary = endpoint.openapi.summary;
			}

			if (typeof endpoint.openapi.description === "string") {
				operation.description = endpoint.openapi.description;
			}

			if (parameters) {
				operation.parameters = structuredClone(parameters);
			}

			if (requestBody && !BODYLESS_METHODS[method]) {
				operation.requestBody = structuredClone(requestBody);
			} else if (isRecord(endpoint.openapi.requestBody)) {
				operation.requestBody = structuredClone(endpoint.openapi.requestBody);
			}

			const takesBody = requestBody !== null && !BODYLESS_METHODS[method];
			operation.responses = buildResponses(
				isRecord(endpoint.openapi.responses)
					? endpoint.openapi.responses
					: null,
				{
					path: Object.keys(pathParamSchemas).length > 0,
					query: queryParameters.length > 0,
					body: takesBody,
					cursor: takesCursor,
				},
				takesBody || isRecord(endpoint.openapi.requestBody),
			);

			pathItem[method] = operation;
		}
	}

	const sortedPaths: Record<string, unknown> = {};
	for (const template of Object.keys(paths).sort((left, right) =>
		left.localeCompare(right),
	)) {
		const pathItem = paths[template];
		if (!pathItem) {
			continue;
		}

		const sortedItem: JsonRecord = {};
		for (const method of METHOD_ORDER) {
			const operation = pathItem[method];
			if (operation) {
				sortedItem[method] = operation;
			}
		}

		sortedPaths[template] = sortedItem;
	}

	const { webhooks, hoisted } = buildWebhooks(version, ctx, operationIds);
	tagNames.add(WEBHOOKS_TAG);

	const appName = ctx.options.appName || ctx.appName || "Senly";
	const document: OpenApiDocument = {
		openapi: "3.1.0",
		info: {
			title: `${appName} API`,
			version,
			description: `HTTP API reference for ${appName}, generated from the running instance at API version ${version}.`,
			"x-senly-api-version": version,
		},
		servers: [{ url: resolveServerUrl(ctx, serverUrl) }],
		tags: [...tagNames]
			.sort((left, right) => left.localeCompare(right))
			.map((name) => ({ name })),
		paths: sortedPaths,
		webhooks,
		components: {
			schemas: buildComponentSchemas(
				version,
				[sortedPaths, webhooks],
				requestComponents,
				hoisted,
			),
		},
	};

	assertNoDanglingRefs(document);

	return document;
};
