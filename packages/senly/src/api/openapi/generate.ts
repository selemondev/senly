/**
 * Senly's own OpenAPI 3.1 document generator.
 *
 * better-call ships a `generator()` (`dist/openapi.mjs`) that Senly cannot use
 * for documentation: it keeps a module-level `paths` accumulator shared across
 * calls, only emits GET and POST (dropping every PUT/PATCH/DELETE endpoint),
 * overwrites `paths[path]` so two methods on one path collide, reads
 * `operationId` only from `metadata.openapi`, always emits an empty
 * `components.schemas`, hardcodes `info.title`, and leaves rou3 `:id` path
 * syntax in the document. Every rule below is a fix for one of those defects.
 *
 * The generator is a pure function of its inputs — no module-level mutable
 * state — so two consecutive calls with the same context deep-equal.
 */

import { SenlyError } from "@senly/errors";
import * as z from "zod";

import type { PaymentContext } from "../../types/context";
import type { SenlyOptions } from "../../types/init";
import { getSchema, getSchemaNameForComponent } from "../../utils/schemas";
import type { ApiVersion } from "../../utils/version";
import {
	API_VERSIONS,
	DEFAULT_VERSION,
	isValidVersion,
	LATEST_VERSION,
} from "../../utils/version";
import { getRouterEndpoints } from "../index";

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
	components: { schemas: Record<string, unknown> };
};

export type BuildOpenApiDocumentInput<
	Options extends SenlyOptions = SenlyOptions,
> = {
	/** The booted instance's `$context`. */
	ctx: PaymentContext<Options>;
	/** Date-based API version to document; defaults to `ctx.options.version`. */
	version?: string;
	/** Playground/server URL; defaults to `baseURL` + `basePath`. */
	serverUrl?: string;
};

type JsonRecord = Record<string, unknown>;

/** The registered schema exports `getSchema` can resolve. */
type RegisteredSchemaName = Parameters<typeof getSchema>[1];

/** OpenAPI operation keys, in the order they are emitted under a path item. */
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

/**
 * better-call's `Method` union includes `"*"`, which accepts any of the five
 * HTTP methods it routes. OpenAPI has no wildcard operation, so a wildcard
 * endpoint is documented as those five concrete operations.
 */
const WILDCARD_METHODS = ["get", "post", "put", "patch", "delete"] as const;

const COMPONENT_REF_PREFIX = "#/components/schemas/";

/**
 * Display names for first path segments whose humanized form would be wrong.
 * Everything else is humanized (`payment_intents` -> `Payment Intents`).
 */
const TAG_DISPLAY_NAMES: Record<string, string> = {
	checkout: "Checkout Sessions",
	invoice_line_items: "Invoice Items",
};

/** Export names of request schemas convert with zod's `input` view. */
const REQUEST_SCHEMA_PATTERN =
	/(?:Request|Create|Update|Retrieve|Delete|List|Query)Schema$/;

/** The only media type Senly's endpoints accept a body in. */
const JSON_MEDIA_TYPE = "application/json";

/**
 * Methods whose request body has no defined semantics. A synthesized body is
 * suppressed for these, so a wildcard endpoint (`"*"`, expanded to five
 * operations) never documents a GET body.
 */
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

/**
 * Converts rou3 route syntax to an OpenAPI path template and reports the path
 * parameters it found: `:id` -> `{id}`, `**:rest` -> `{rest}`, and the unnamed
 * wildcards `**`/`*` -> `{path}`/`{wildcard}` (suffixed when repeated).
 */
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
	openapi: JsonRecord;
	/**
	 * The endpoint's declared body schema, when the router still carries it.
	 * Registered schemas are erased to `z.any()` at runtime; those arrive as
	 * `bodySchemaName` instead.
	 */
	body: unknown;
	/** Export name of the registered body schema the runtime options erased. */
	bodySchemaName: string | null;
};

// STRUCTURAL: `method` is read off the router's runtime options record, which
// keeps no declared type, so whatever is there is normalized rather than
// trusted.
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

/**
 * Reads one flat-map entry. Endpoints are callable objects, so the `typeof`
 * guard must accept functions. Returns `null` for entries that are not
 * documentable: no route path, no method, or `metadata.SERVER_ONLY`.
 *
 * STRUCTURAL: the flat map's entries are the router's own runtime objects,
 * which carry no type once the endpoint tree is flattened, so each candidate
 * is proven here before it is read.
 */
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
	if (metadata.SERVER_ONLY === true) {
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
		// Senly declares `operationId` at the endpoint's TOP level; better-call
		// only ever read it from `metadata.openapi`.
		operationId: topLevelOperationId ?? metadataOperationId,
		openapi,
		body: options.body,
		bodySchemaName:
			typeof senly.bodySchemaName === "string" ? senly.bodySchemaName : null,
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

// STRUCTURAL: the `parameters` overlay is author-supplied OpenAPI JSON carried
// on a `JsonRecord`, so neither the list nor its entries have a declared shape.
const readDeclaredPathParams = (parameters: unknown): string[] => {
	if (!Array.isArray(parameters)) {
		return [];
	}

	const names: string[] = [];
	for (const parameter of parameters) {
		if (!isRecord(parameter) || parameter.in !== "path") {
			continue;
		}

		if (typeof parameter.name === "string") {
			names.push(parameter.name);
		}
	}

	return names;
};

const buildParameters = (
	openapi: JsonRecord,
	pathParams: string[],
): unknown[] | null => {
	const declared = Array.isArray(openapi.parameters) ? openapi.parameters : [];
	const declaredPathParams = readDeclaredPathParams(declared);
	const derived = pathParams.flatMap((name) =>
		declaredPathParams.includes(name)
			? []
			: [
					{
						name,
						in: "path",
						required: true,
						schema: { type: "string" },
					},
				],
	);

	if (declared.length === 0 && derived.length === 0) {
		return null;
	}

	return [...structuredClone(declared), ...derived];
};

/**
 * Declared tags win; otherwise the tag is derived from the first path segment
 * so a Stripe-style sidebar can group the operation.
 */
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

	// Never emit a `Default` bucket: an untaggable path stays untagged.
	return derived.length > 0 ? [derived] : [];
};

// STRUCTURAL: this walks a generated JSON Schema document of arbitrary depth,
// where every node is an object, an array or a scalar and none of them has a
// type of its own.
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

// STRUCTURAL: the same arbitrary JSON Schema document, rebuilt node by node
// with the renamed `$ref`s, so input and output are as untyped as the document.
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

/**
 * zod emits shared/recursive sub-schemas into a schema-local `$defs` block with
 * `#/$defs/__schema0` refs. Those refs dangle once the schema is inlined under
 * `components.schemas`, so each def is hoisted to its own component and the
 * refs are rebased onto `#/components/schemas/…`.
 */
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

/**
 * Marker `override` leaves on a schema whose `default` zod is about to compute
 * by calling a getter. zod writes `default` AFTER `override` runs, so the
 * value cannot be blanked in place; `dropComputedDefaults` removes both keys.
 */
const COMPUTED_DEFAULT = "x-senly-computed-default";

// STRUCTURAL: another walk over the arbitrary JSON Schema document, dropping
// the marker key and the default zod computed beside it.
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

/**
 * Converts a Zod schema to the JSON Schema the document carries, without any
 * default that a reader cannot rely on.
 *
 * zod keeps `.default()` behind a getter that CALLS a function default while
 * converting, and the function itself is closed over and unreachable — so a
 * computed default can only be recognized from what two reads give back. An
 * unstable value, or a `Date` (a wall-clock reading, whose two reads can land
 * in the same millisecond), is not a documentable constant:
 * `z.coerce.date().default(() => new Date())` would otherwise stamp the moment
 * of generation into the document and break this generator's "two consecutive
 * builds deep-equal" contract. A literal default — `.default(10)`,
 * `.default({})` — is stable and is kept.
 */
const toJsonSchema = (
	schema: z.ZodType,
	io: "input" | "output",
): JsonRecord | null => {
	const converted = z.toJSONSchema(schema, {
		io,
		unrepresentable: "any",
		cycles: "ref",
		reused: "inline",
		override: ({ zodSchema, jsonSchema }) => {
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
			}
		},
	});

	const normalized = dropComputedDefaults(converted);
	return isRecord(normalized) ? normalized : null;
};

/**
 * `getSchema` throws for a deprecated version and for a schema the requested
 * version's module does not export. Neither is a reason to turn the whole
 * document into a 500: a component left unresolved is named by the
 * dangling-`$ref` check, and a request schema a version does not carry simply
 * documents no body.
 *
 * Exported for the test that pins the guard — `getSchema` throwing while this
 * returns `null` is the whole behaviour.
 */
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

/**
 * Resolves one `#/components/schemas/<name>` target through the version
 * registry and converts the Zod schema to JSON Schema. Returns `null` when the
 * component has no registered schema — the dangling-`$ref` check reports it.
 */
const resolveComponent = (
	version: ApiVersion,
	componentName: string,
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
		REQUEST_SCHEMA_PATTERN.test(schemaName) ? "input" : "output",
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

/**
 * The component a registered request schema is emitted under, or `null` when a
 * `$ref` would not round-trip: the component name must resolve back to this
 * same export, and `resolveComponent` must convert it with `io: "input"`, or
 * the reference would point at the response view of a request schema.
 */
const componentNameForRequestSchema = (schemaName: string): string | null => {
	if (!REQUEST_SCHEMA_PATTERN.test(schemaName)) {
		return null;
	}

	const componentName = toPascalCase(schemaName.replace(/Schema$/, ""));
	return getSchemaNameForComponent(componentName) === schemaName
		? componentName
		: null;
};

/**
 * Synthesizes the request body an endpoint documents from the Zod schema it
 * validates bodies against, so an endpoint that never hand-wrote
 * `metadata.openapi.requestBody` still renders a body and a usable playground.
 *
 * `buildRuntimeEndpointOptions` swaps a registered body schema for `z.any()`
 * (the version middleware validates instead) and records the export name, so
 * the name is resolved through the version registry: the body documented for
 * version X is the schema version X registered, not whatever the current
 * module exports. Route-local schemas are not registered, are therefore still
 * on `options.body`, and convert inline.
 */
const buildRequestBody = (
	version: ApiVersion,
	endpoint: DocumentedEndpoint,
): JsonRecord | null => {
	const schemaName = endpoint.bodySchemaName;
	let schema: z.ZodType | null = null;
	let componentName: string | null = null;

	if (schemaName) {
		// SAFETY: `metadata.senly.bodySchemaName` is written by
		// `buildRuntimeEndpointOptions` from `getSchemaNameForValue`, whose
		// return type IS the registered-name union; better-call's `metadata`
		// index signature widens it to `string` on the way back out.
		// `readVersionedSchema` returns `null` rather than throwing if this
		// version does not register the name after all.
		const registeredName = schemaName as RegisteredSchemaName;
		schema = readVersionedSchema(version, registeredName);
		componentName = componentNameForRequestSchema(registeredName);
	} else if (endpoint.body instanceof z.ZodType) {
		schema = endpoint.body;
	}

	if (!schema) {
		return null;
	}

	const converted = componentName
		? { $ref: `${COMPONENT_REF_PREFIX}${componentName}` }
		: toJsonSchema(schema, "input");
	if (!converted) {
		return null;
	}

	const requestBody: JsonRecord = {};
	// A schema that accepts `undefined` documents a body the caller may omit.
	if (!schema.safeParse(undefined).success) {
		requestBody.required = true;
	}

	requestBody.content = { [JSON_MEDIA_TYPE]: { schema: converted } };
	return requestBody;
};

/**
 * Resolves the transitive closure of component refs reachable from `paths`,
 * because a converted component can itself reference further components.
 */
const buildComponentSchemas = (
	version: ApiVersion,
	paths: Record<string, unknown>,
): Record<string, unknown> => {
	const seeds = new Set<string>();
	collectRefs(paths, seeds);

	const pending: string[] = [];
	for (const ref of seeds) {
		const name = componentNameFromRef(ref);
		if (name) {
			pending.push(name);
		}
	}

	const resolved: Record<string, unknown> = {};
	const visited = new Set<string>();

	while (pending.length > 0) {
		const componentName = pending.shift();
		if (!componentName || visited.has(componentName)) {
			continue;
		}

		visited.add(componentName);
		const component = resolveComponent(version, componentName);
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

/**
 * Walks the finished document and fails loudly on any `$ref` that does not
 * resolve to an emitted component. A document with a dangling ref renders as a
 * broken, silently empty schema in the reference UI.
 */
export const assertNoDanglingRefs = (document: OpenApiDocument) => {
	const refs = new Set<string>();
	collectRefs(document.paths, refs);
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

/** Version metadata `listApiVersions` reads; the registry is the real source. */
type ApiVersionSummary = { deprecated: boolean };

/**
 * The versions a document consumer (the reference's version selector) may
 * choose from. Deprecated versions are excluded because `getSchema` refuses
 * them, so offering one would hand the caller a choice the generator cannot
 * build; `current` follows the same filter rather than naming a version that
 * is not on the list.
 *
 * `registry` exists so the deprecated branch is reachable from a test: the
 * real registry is a compile-time constant with no registration API, so a
 * snapshot is the only alternative to mutating module state.
 */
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

	for (const [key, value] of Object.entries(endpoints)) {
		const endpoint = readEndpoint(key, value);
		if (!endpoint) {
			continue;
		}

		const { template, params } = toOpenApiPathTemplate(endpoint.path);
		const pathItem = paths[template] ?? {};
		paths[template] = pathItem;

		const parameters = buildParameters(endpoint.openapi, params);
		const requestBody = buildRequestBody(version, endpoint);
		const tags = readTags(endpoint.openapi, template);
		for (const tag of tags) {
			tagNames.add(tag);
		}

		for (const method of endpoint.methods) {
			const baseOperationId =
				endpoint.operationId ?? slugifyOperationId(method, template);
			// A single endpoint declaring several methods (an array, or
			// better-call's `"*"`) needs one id per emitted operation.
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

			if (typeof endpoint.openapi.summary === "string") {
				operation.summary = endpoint.openapi.summary;
			}

			if (typeof endpoint.openapi.description === "string") {
				operation.description = endpoint.openapi.description;
			}

			if (parameters) {
				operation.parameters = structuredClone(parameters);
			}

			// An endpoint's hand-written body always wins over the synthesized
			// one; the generator never second-guesses declared metadata.
			if (isRecord(endpoint.openapi.requestBody)) {
				operation.requestBody = structuredClone(endpoint.openapi.requestBody);
			} else if (requestBody && !BODYLESS_METHODS[method]) {
				operation.requestBody = structuredClone(requestBody);
			}

			operation.responses = isRecord(endpoint.openapi.responses)
				? structuredClone(endpoint.openapi.responses)
				: { "200": { description: "Successful response" } };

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
		components: { schemas: buildComponentSchemas(version, sortedPaths) },
	};

	assertNoDanglingRefs(document);

	return document;
};
