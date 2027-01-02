import { SenlyError } from "@senly/errors";
import { inspectProviderCallbacks } from "@senly/provider";
import { Currency, EventsEnum } from "@senly/shared";
import { describe, expect, test } from "vitest";
import * as z from "zod";

import { getRouterEndpoints, router } from "@/core/api";
import type { OpenApiDocument } from "@/core/api/openapi/generate";
import {
	assertNoDanglingRefs,
	buildOpenApiDocument,
	listApiVersions,
	readVersionedSchema,
} from "@/core/api/openapi/generate";
import { apiErrorType } from "@/core/api/utils/error-type";
import type { OpenApiJsonValue } from "@/core/api/utils/openapi";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type { ResolvedSenlyPlugin } from "@/core/plugins";
import { redirectPathSchema } from "@/core/schemas/versions/2026-11-26/api/redirect-path";
import type { PaymentContext } from "@/core/types/context";
import { getSchema, getSchemaNameForComponent } from "@/core/utils/schemas";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

import {
	mutationPolicies,
	matchMutation,
} from "../../../../mcp/src/security/mutation-policy";

const VERSION = "2026-11-26";

// STRUCTURAL: checks whether an arbitrary JSON value is a string.
const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const testContext = partialFake<PaymentContext>({
	appName: "Acme",
	baseURL: "https://api.acme.test/api/billing",
	tunnelURL: "",
	version: "0.0.0-test",
	plugins: [],
	pluginNamespaces: {},
	paymentRegistry: new ProviderRegistry(),
	options: {
		appName: "Acme",
		baseURL: "https://api.acme.test",
		basePath: "/api/billing",
		version: VERSION,
	},
});

type Operation = {
	operationId: string;
	summary?: string;
	description?: string;
	tags?: string[];
	parameters?: {
		name: string;
		in: string;
		required?: boolean;
		schema?: { type?: string; format?: string; pattern?: string };
	}[];
	requestBody?: unknown;
	responses?: Record<string, OpenApiJsonValue>;
	"x-senly-server-only"?: boolean;
};

// SAFETY: the generator always emits each path item as a method-to-operation record.
const pathItem = (
	source: OpenApiDocument,
	template: string,
): Record<string, Operation> =>
	(source.paths[template] ?? {}) as Record<string, Operation>;

// STRUCTURAL: traverses arbitrary nested OpenAPI JSON document nodes by key path.
const at = (node: unknown, ...keys: string[]): unknown =>
	keys.reduce<unknown>(
		(current, key) =>
			current instanceof Object
				? Object.entries(current).find(([entryKey]) => entryKey === key)?.[1]
				: undefined,
		node,
	);

const readOperations = (
	source: OpenApiDocument,
): { template: string; method: string; operation: Operation }[] => {
	const rows: { template: string; method: string; operation: Operation }[] = [];
	for (const template of Object.keys(source.paths)) {
		for (const [method, operation] of Object.entries(
			pathItem(source, template),
		)) {
			rows.push({ template, method, operation });
		}
	}

	return rows;
};

// STRUCTURAL: walks arbitrary nested OpenAPI document nodes to collect $ref strings.
const collectRefs = (node: unknown, out: Set<string>) => {
	if (Array.isArray(node)) {
		for (const item of node) {
			collectRefs(item, out);
		}
		return;
	}

	if (!(node instanceof Object)) {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "$ref" && isString(value)) {
			out.add(value);
			continue;
		}

		collectRefs(value, out);
	}
};

// STRUCTURAL: walks arbitrary nested OpenAPI document nodes to collect regex pattern strings.
const collectPatterns = (node: unknown, out: string[]) => {
	if (Array.isArray(node)) {
		for (const item of node) {
			collectPatterns(item, out);
		}
		return;
	}

	if (!(node instanceof Object)) {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		if (key === "pattern" && isString(value)) {
			out.push(value);
			continue;
		}

		collectPatterns(value, out);
	}
};

// STRUCTURAL: walks arbitrary nested OpenAPI document nodes to find metadata objects with narrowed additionalProperties.
const collectNarrowedMetadata = (
	node: unknown,
	path: string,
	out: string[],
) => {
	if (Array.isArray(node)) {
		node.forEach((item, index) =>
			collectNarrowedMetadata(item, `${path}[${index}]`, out),
		);
		return;
	}
	if (!(node instanceof Object)) return;
	for (const [key, value] of Object.entries(node)) {
		if (
			key === "metadata" &&
			value instanceof Object &&
			!Array.isArray(value) &&
			"type" in value &&
			value.type === "object" &&
			"additionalProperties" in value &&
			value.additionalProperties !== true
		) {
			const ap = value.additionalProperties;
			const allowsJson =
				ap instanceof Object &&
				!Array.isArray(ap) &&
				(("anyOf" in ap &&
					Array.isArray(ap.anyOf) &&
					ap.anyOf.some(
						(entry: OpenApiJsonValue) =>
							entry instanceof Object &&
							"type" in entry &&
							entry.type === "boolean",
					)) ||
					("$ref" in ap && isString(ap.$ref)));
			if (!allowsJson) {
				out.push(`${path}.${key}`);
			}
		}
		collectNarrowedMetadata(value, `${path}.${key}`, out);
	}
};

const documentedLastError = z.object({
	properties: z.object({ type: z.object({ enum: z.unknown() }) }),
});

// STRUCTURAL: walks arbitrary nested OpenAPI document nodes to collect last_error.type enums.
const collectLastErrorTypeEnums = (node: unknown, out: unknown[]) => {
	if (!(node instanceof Object)) {
		return;
	}

	for (const [key, value] of Object.entries(node)) {
		const schema =
			key === "last_error" ? documentedLastError.safeParse(value) : null;
		if (schema?.success) {
			out.push(schema.data.properties.type.enum);
			continue;
		}

		collectLastErrorTypeEnums(value, out);
	}
};

type RouterEndpoint = {
	path: string;
	options: {
		method?: unknown;
		body?: unknown;
		params?: unknown;
		query?: unknown;
		operationId?: string;
		metadata?: {
			hideFromReference?: boolean;
			senly?: { bodySchemaName?: string; querySchemaName?: string };
			openapi?: {
				summary?: string;
				description?: string;
				parameters?: { name?: unknown; in?: unknown; schema?: unknown }[];
				requestBody?: unknown;
				requestBodyExample?: unknown;
				responses?: Record<string, { description: string }>;
			};
		};
	};
};

const routerEndpoints = (): RouterEndpoint[] =>
	Object.values(getRouterEndpoints(testContext)).filter(
		(value): value is RouterEndpoint =>
			value instanceof Function && "path" in value && "options" in value,
	);

const routerEndpoint = (operationId: string): RouterEndpoint => {
	const found = routerEndpoints().find(
		(endpoint) => endpoint.options.operationId === operationId,
	);

	if (!found) {
		throw new Error(`No router endpoint declares operationId ${operationId}`);
	}

	return found;
};

const webhookTags = z.array(z.string());

const document = await buildOpenApiDocument({ ctx: testContext });
const operations = readOperations(document);

describe("buildOpenApiDocument", () => {
	test("MCP reviews every mounted mutation, including routes hidden from OpenAPI", () => {
		const mounted = routerEndpoints().flatMap(({ path, options }) => {
			const methods = z
				.union([z.string(), z.array(z.string())])
				.parse(options.method);
			return [methods]
				.flat()
				.filter((method) => !["GET", "OPTIONS", "HEAD"].includes(method))
				.map((method) => method + " " + path.replace(/:(\w+)/g, "{$1}"));
		});
		expect([...new Set(mounted)].sort()).toEqual(
			Object.keys(mutationPolicies).sort(),
		);
		for (const [template, policy] of Object.entries(mutationPolicies)) {
			const [method, path] = template.split(" ");
			expect(
				matchMutation(method!, path!.replace(/\{\w+\}/g, "id_1"))?.policy,
				template,
			).toBe(policy);
		}
		for (const { method, template } of operations) {
			if (!["get", "head", "options"].includes(method))
				expect(
					Object.hasOwn(
						mutationPolicies,
						method.toUpperCase() + " " + template,
					),
					template,
				).toBe(true);
		}
	});
	test("emits every declared HTTP method, not just GET and POST", () => {
		const byMethod = new Map<string, string[]>();
		for (const { method, operation } of operations) {
			byMethod.set(method, [
				...(byMethod.get(method) ?? []),
				operation.operationId,
			]);
		}

		expect(byMethod.get("put")).toContain("updateCustomer");
		expect(byMethod.get("patch")).toContain("updateLicenseKey");
		expect(byMethod.get("delete")).toContain("deleteWebhookEndpoint");
		expect(byMethod.get("get")?.length).toBeGreaterThan(0);
		expect(byMethod.get("post")?.length).toBeGreaterThan(0);
	});

	test("keeps every method declared on a shared path", () => {
		expect(document.paths["/prices/{price_id}/tiers"]).toBeDefined();
		expect(
			Object.keys(pathItem(document, "/prices/{price_id}/tiers")).sort(),
		).toEqual(["delete", "get", "post", "put"]);
	});

	test("templates rou3 path params and declares each one", () => {
		const templated = operations.filter(({ template }) =>
			template.includes("{"),
		);

		expect(templated.length).toBeGreaterThan(0);

		for (const { template, method, operation } of templated) {
			const expected = [...template.matchAll(/\{([^}]+)\}/g)].map(
				(match) => match[1],
			);
			const declared = (operation.parameters ?? []).flatMap((parameter) =>
				parameter.in === "path" ? [parameter.name] : [],
			);

			for (const name of expected) {
				expect(
					declared,
					`${method.toUpperCase()} ${template} is missing path parameter ${name}`,
				).toContain(name);
			}
		}
	});

	test("documents each path param with the schema the endpoint validates", () => {
		const parameters = (template: string, method: string) =>
			pathItem(document, template)[method]?.parameters ?? [];

		expect(
			parameters("/payment_intents/{id}", "get").find(
				(parameter) => parameter.in === "path" && parameter.name === "id",
			),
		).toMatchObject({
			required: true,
			schema: {
				type: "string",
				pattern:
					"^pi_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
			},
		});

		const uuidFormatted = operations.flatMap(
			({ template, method, operation }) =>
				(operation.parameters ?? []).flatMap((parameter) =>
					parameter.in === "path" && parameter.schema?.format === "uuid"
						? [`${method.toUpperCase()} ${template} {${parameter.name}}`]
						: [],
				),
		);
		expect(uuidFormatted).toEqual([]);
	});

	test("documents every id field with its prefixed public id pattern", () => {
		const prefixedIdPattern = (prefix: string) =>
			`^${prefix}_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`;
		const idName = /^(id|.+_ids?|starting_after|ending_before)$/;
		// STRUCTURAL: inspects arbitrary JSON Schema nodes for uuid format.
		const isUuid = (schema: unknown): boolean =>
			schema instanceof Object &&
			(("format" in schema && schema.format === "uuid") ||
				("items" in schema && isUuid(schema.items)));

		const uuidIds: string[] = [];
		// STRUCTURAL: walks arbitrary nested OpenAPI document nodes to find uuid-formatted id schemas.
		const walk = (node: unknown, at: string) => {
			if (!(node instanceof Object)) {
				return;
			}
			if (
				"name" in node &&
				"in" in node &&
				"schema" in node &&
				isString(node.name) &&
				idName.test(node.name) &&
				isUuid(node.schema)
			) {
				uuidIds.push(`${at} ${String(node.in)}:${node.name}`);
			}
			if ("properties" in node && node.properties instanceof Object) {
				for (const [name, schema] of Object.entries(node.properties)) {
					if (idName.test(name) && isUuid(schema)) {
						uuidIds.push(`${at}.${name}`);
					}
				}
			}
			for (const [key, value] of Object.entries(node)) {
				walk(value, `${at}/${key}`);
			}
		};
		walk(document, "#");

		expect(uuidIds).toEqual(["#/components/schemas/CustomerCreate.id"]);

		const listPaymentIntents = pathItem(document, "/payment_intents").get;
		expect(
			listPaymentIntents?.parameters?.find(
				(parameter) => parameter.name === "customer_id",
			)?.schema,
		).toMatchObject({ type: "string", pattern: prefixedIdPattern("cus") });
		expect(listPaymentIntents?.responses?.["200"]).toMatchObject({
			content: {
				"application/json": {
					schema: {
						properties: {
							data: {
								items: {
									properties: {
										customer_id: { pattern: prefixedIdPattern("cus") },
									},
								},
							},
						},
					},
				},
			},
		});
		expect(document.components.schemas.InvoiceCreateRequest).toMatchObject({
			properties: {
				customer_id: { pattern: prefixedIdPattern("cus") },
				subscription_id: { pattern: prefixedIdPattern("sub") },
			},
		});
	});

	test("leaves no rou3 syntax or wildcard in any path template", () => {
		for (const template of Object.keys(document.paths)) {
			expect(template).not.toMatch(/[:*]/);
		}

		expect(document.paths["/customers/{id}"]).toBeDefined();
		expect(document.paths["/customers/:id"]).toBeUndefined();
	});

	test("gives every operation a unique operationId", () => {
		const ids = operations.map(({ operation }) => operation.operationId);

		expect(ids.every((id) => id.length > 0)).toBe(true);
		expect(new Set(ids).size).toBe(ids.length);
	});

	test("lifts operationId from the endpoint's top-level options", () => {
		expect(pathItem(document, "/customers/{id}").get?.operationId).toBe(
			"retrieveCustomer",
		);
	});

	test("carries the endpoint's openapi metadata through verbatim", () => {
		const source = routerEndpoint("createCustomer").options.metadata?.openapi;
		const emitted = pathItem(document, "/customers").post;

		expect(source?.requestBodyExample).toBeDefined();
		expect(emitted?.summary).toBe(source?.summary);
		expect(emitted?.description).toBe(source?.description);
		expect(emitted?.requestBody).toEqual({
			required: true,
			content: {
				"application/json": {
					schema: { $ref: "#/components/schemas/CustomerCreate" },
					example: source?.requestBodyExample,
				},
			},
		});
		for (const [status, { description }] of Object.entries(
			source?.responses ?? {},
		)) {
			expect(emitted?.responses?.[status]).toMatchObject({ description });
		}
	});

	test("synthesizes a request body from the schema the endpoint validates", () => {
		expect(pathItem(document, "/refunds").post?.requestBody).toEqual({
			required: true,
			content: {
				"application/json": {
					schema: { $ref: "#/components/schemas/RefundCreateRequest" },
				},
			},
		});
		expect(pathItem(document, "/meters").post?.requestBody).toEqual({
			required: true,
			content: {
				"application/json": {
					schema: { $ref: "#/components/schemas/MeterCreate" },
				},
			},
		});

		expect(document.components.schemas.RefundCreateRequest).toMatchObject({
			type: "object",
			required: ["payment_intent_id"],
			properties: {
				payment_intent_id: {
					type: "string",
					example: "pi_0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
				},
				amount: { type: "integer" },
			},
		});
	});

	test("marks a body required only when the schema refuses an absent one", () => {
		expect(
			pathItem(document, "/refunds/{id}/process").post?.requestBody,
		).toEqual({
			content: {
				"application/json": {
					schema: { $ref: "#/components/schemas/RefundProcessRequest" },
				},
			},
		});
	});

	test("names every route that hand-writes OpenAPI type info its validation schemas generate", () => {
		const handWrittenBodies = [
			"initiatePaymentByToken",
			"payCheckoutSessionByToken",
		];
		const offenders: string[] = [];

		for (const { path, options } of routerEndpoints()) {
			const route = options.operationId ?? path;
			const openapi = options.metadata?.openapi;
			const validatesBody =
				options.metadata?.senly?.bodySchemaName !== undefined ||
				options.body instanceof z.ZodType;
			if (
				openapi?.requestBody !== undefined &&
				(validatesBody || !handWrittenBodies.includes(route))
			) {
				offenders.push(`${route}: requestBody`);
			}

			const validated = new Set<string>();
			for (const [location, schema] of [
				["path", options.params],
				["query", options.query],
			] as const) {
				if (schema instanceof z.ZodObject) {
					for (const name of Object.keys(schema.shape)) {
						validated.add(`${location}:${name}`);
					}
				}
			}
			for (const parameter of openapi?.parameters ?? []) {
				const key = `${String(parameter.in)}:${String(parameter.name)}`;
				if (parameter.schema !== undefined && validated.has(key)) {
					offenders.push(`${route}: parameter ${key}`);
				}
			}
		}

		expect(offenders).toEqual([]);
	});

	test("uses a hand-written requestBody only for an endpoint that validates no body", () => {
		const source = routerEndpoint("payCheckoutSessionByToken").options.metadata
			?.openapi?.requestBody;
		const emitted = operations.find(
			({ operation }) => operation.operationId === "payCheckoutSessionByToken",
		)?.operation.requestBody;

		expect(source).toBeDefined();
		expect(emitted).toEqual(source);
	});

	test("documents a body for every operation whose endpoint validates one", () => {
		const missing: string[] = [];
		let covered = 0;

		for (const endpoint of routerEndpoints()) {
			if (!endpoint.options.metadata?.senly?.bodySchemaName) {
				continue;
			}

			const template = endpoint.path.replace(/:([^/]+)/g, "{$1}");
			const method = String(endpoint.options.method).toLowerCase();
			const operation = pathItem(document, template)[method];
			if (!operation) {
				continue;
			}

			covered += 1;
			if (!operation.requestBody) {
				missing.push(`${method.toUpperCase()} ${template}`);
			}
		}

		expect(missing).toEqual([]);
		expect(covered).toBeGreaterThan(40);
	});

	test("reads the recorded schema name, never re-validating at the endpoint", () => {
		const endpoint = routerEndpoint("createRefund");

		expect(endpoint.options.body).toBeInstanceOf(z.ZodAny);
		expect(endpoint.options.metadata?.senly?.bodySchemaName).toBe(
			"refundCreateRequestSchema",
		);
	});

	test("never documents a default it computed from the clock", () => {
		const usageEvent = document.components.schemas.UsageEventCreate;

		expect(usageEvent).toHaveProperty("properties.timestamp", {});
		expect(usageEvent).toHaveProperty("properties.properties.default", {});
	});

	test("tags every operation and mirrors those tags at the top level", () => {
		const used = new Set<string>();
		for (const { template, method, operation } of operations) {
			expect(
				operation.tags,
				`${method.toUpperCase()} ${template} has no tag`,
			).toBeTruthy();
			expect(operation.tags?.length).toBeGreaterThan(0);
			for (const tag of operation.tags ?? []) {
				used.add(tag);
			}
		}
		for (const { post } of Object.values(document.webhooks)) {
			for (const tag of webhookTags.parse(post.tags)) {
				used.add(tag);
			}
		}

		const declared = document.tags.map((tag) => tag.name);

		expect(declared).toEqual(
			[...used].sort((left, right) => left.localeCompare(right)),
		);
		expect(declared).not.toContain("Default");
		expect(declared).toContain("Customers");
	});

	test("derives tag and path parameters for an endpoint declaring neither", async () => {
		const withPlugin: PaymentContext = {
			...testContext,
			pluginNamespaces: partialFake<PaymentContext["pluginNamespaces"]>({
				demo: {
					grantWidget: Object.assign(async () => undefined, {
						path: "/demo_widgets/:widget_id/grant",
						options: {
							method: "POST" as const,
							operationId: "grantDemoWidget",
						},
					}),
					retrieveWidget: Object.assign(async () => undefined, {
						path: "/demo_widgets/:widget_id",
						options: {
							method: "GET" as const,
							operationId: "retrieveDemoWidget",
							metadata: {
								openapi: { description: "Retrieve a demo widget." },
							},
						},
					}),
				},
			}),
		};

		const pluginDocument = await buildOpenApiDocument({ ctx: withPlugin });
		expect(
			pathItem(pluginDocument, "/demo_widgets/{widget_id}/grant").post
				?.operationId,
		).toBe("grantDemoWidget");
		expect(matchMutation("POST", "/demo_widgets/w_1/grant")).toBeNull();
		const widget = pathItem(pluginDocument, "/demo_widgets/{widget_id}").get;

		expect(widget?.operationId).toBe("retrieveDemoWidget");
		expect(widget?.tags).toEqual(["Demo Widgets"]);
		expect(widget?.parameters).toEqual([
			{
				name: "widget_id",
				in: "path",
				required: true,
				schema: { type: "string" },
			},
		]);
		expect(pluginDocument.tags.map((tag) => tag.name)).toContain(
			"Demo Widgets",
		);
	});

	test("documents each query parameter the endpoint validates", () => {
		const parameters = pathItem(document, "/products").get?.parameters ?? [];

		expect(
			parameters.map(({ name, in: location }) => [location, name]),
		).toEqual([
			["query", "active"],
			["query", "limit"],
			["query", "starting_after"],
			["query", "ending_before"],
		]);
		expect(parameters.find(({ name }) => name === "limit")).toEqual({
			name: "limit",
			in: "query",
			required: false,
			schema: {
				type: "integer",
				exclusiveMinimum: 0,
				maximum: 100,
				default: 10,
			},
			description: "Number of objects to return.",
		});
		expect(
			parameters.find(({ name }) => name === "starting_after"),
		).toMatchObject({
			required: false,
			schema: {
				type: "string",
				pattern: expect.stringMatching(/^\^prod_/),
				example: "prod_0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
			},
		});
	});

	test("documents exactly the query fields of every list the router validates", () => {
		const mismatched = routerEndpoints().flatMap((endpoint) => {
			const { metadata, query } = endpoint.options;
			const name = metadata?.senly?.querySchemaName;
			const schema = name
				? // SAFETY: route metadata holds the name `getSchemaNameForValue` returned for this query schema.
					getSchema(VERSION, name as Parameters<typeof getSchema>[1])
				: query;
			if (
				metadata?.hideFromReference === true ||
				!(schema instanceof z.ZodObject)
			) {
				return [];
			}

			const template = endpoint.path.replace(/:([^/]+)/g, "{$1}");
			const method = String(endpoint.options.method).toLowerCase();
			const documented = (
				pathItem(document, template)[method]?.parameters ?? []
			)
				.flatMap((parameter) =>
					parameter.in === "query" ? [parameter.name] : [],
				)
				.sort();
			const validated = Object.keys(schema.shape).sort();
			return JSON.stringify(documented) === JSON.stringify(validated)
				? []
				: [`${endpoint.options.operationId}: ${documented} != ${validated}`];
		});

		expect(mismatched).toEqual([]);
	});

	test("derives the 400 and overlays from the inputs an endpoint validates", () => {
		const operation = (operationId: string) =>
			operations.find((row) => row.operation.operationId === operationId)
				?.operation;

		expect(operation("listDiscountCodes")?.responses?.["400"]).toMatchObject({
			description: "Invalid path parameter or query parameter",
			content: {
				"application/json": {
					schema: {
						properties: {
							error: {
								properties: {
									code: { enum: ["VALIDATION_ERROR", "INVALID_CURSOR"] },
									param: { type: "string" },
								},
							},
						},
					},
				},
			},
		});
		expect(
			operation("listSubscriptionItems")?.parameters?.find(
				({ name }) => name === "subscription_id",
			),
		).toMatchObject({ in: "query", required: true });
		expect(
			operation("createPaymentLink")?.parameters?.map(({ name }) => name),
		).toContain("Idempotency-Key");
	});

	test("documents a server-only endpoint and marks it x-senly-server-only", async () => {
		const withPlugin: PaymentContext = {
			...testContext,
			pluginNamespaces: partialFake<PaymentContext["pluginNamespaces"]>({
				demo: {
					listWidgets: Object.assign(async () => undefined, {
						path: "/demo_widgets",
						options: {
							method: "GET" as const,
							operationId: "listDemoWidgets",
							metadata: { SERVER_ONLY: true },
						},
					}),
					retrieveWidget: Object.assign(async () => undefined, {
						path: "/demo_widgets/:widget_id",
						options: {
							method: "GET" as const,
							operationId: "retrieveDemoWidget",
						},
					}),
				},
			}),
		};

		const pluginDocument = await buildOpenApiDocument({ ctx: withPlugin });

		expect(
			pathItem(pluginDocument, "/demo_widgets").get?.["x-senly-server-only"],
		).toBe(true);
		expect(
			pathItem(pluginDocument, "/demo_widgets/{widget_id}").get,
		).not.toHaveProperty("x-senly-server-only");
	});

	test("populates components.schemas with no dangling $ref", () => {
		const names = Object.keys(document.components.schemas);

		expect(names.length).toBeGreaterThan(0);

		const refs = new Set<string>();
		collectRefs(document.paths, refs);
		collectRefs(document.webhooks, refs);
		collectRefs(document.components.schemas, refs);

		expect(refs.size).toBeGreaterThan(0);

		const dangling = [...refs].filter(
			(ref) =>
				!ref.startsWith("#/components/schemas/") ||
				!names.includes(ref.slice("#/components/schemas/".length)),
		);

		expect(dangling).toEqual([]);
		expect(() => assertNoDanglingRefs(document)).not.toThrow();
	});

	test("documents a nullable test_clock_id on every resource that returns it", () => {
		const undocumented = [
			"/customers/{id}",
			"/subscriptions/{id}",
			"/invoices/{id}",
			"/payment_intents/{id}",
			"/refunds/{id}",
			"/checkout/sessions/{id}",
		].filter((template) => {
			const response = at(
				pathItem(document, template).get,
				"responses",
				"200",
				"content",
				"application/json",
				"schema",
			);
			const ref = at(response, "$ref");
			const schema = isString(ref)
				? document.components.schemas[ref.slice("#/components/schemas/".length)]
				: response;
			const property = at(schema, "properties", "test_clock_id");
			const nullable =
				at(property, "nullable") === true ||
				JSON.stringify(at(property, "anyOf") ?? []).includes('"type":"null"');
			return !nullable;
		});

		expect(undocumented).toEqual([]);
	});

	test("reports a component with no registered schema instead of throwing", () => {
		// SAFETY: a deliberately unregistered name; getSchema throws on it, and the generator must leave the component absent.
		const unregistered = "notARegisteredSchema" as Parameters<
			typeof readVersionedSchema
		>[1];

		expect(() => getSchema(VERSION, unregistered)).toThrow();
		expect(readVersionedSchema(VERSION, unregistered)).toBeNull();
		expect(getSchemaNameForComponent("NotGenerated")).toBeNull();

		const broken: OpenApiDocument = {
			...document,
			paths: {
				"/broken": {
					get: {
						operationId: "broken",
						responses: {
							"200": {
								content: {
									"application/json": {
										schema: { $ref: "#/components/schemas/NotGenerated" },
									},
								},
							},
						},
					},
				},
			},
		};

		expect(() => assertNoDanglingRefs(broken)).toThrow(SenlyError);
		expect(() => assertNoDanglingRefs(broken)).toThrow(
			/no component schema was generated for: NotGenerated/,
		);
	});

	test("keeps provider callbacks outside Core routes, MCP mutations and OpenAPI", () => {
		const mounted = Object.values(getRouterEndpoints(testContext)).flatMap(
			(endpoint) =>
				endpoint instanceof Function &&
				"path" in endpoint &&
				isString(endpoint.path)
					? [endpoint.path]
					: [],
		);

		const provider = testDarajaProvider({
			...darajaFixtureEnv(),
			DARAJA_C2B_ENABLED: "true",
			DARAJA_C2B_VERIFICATION: "pull",
		});
		const { callbacks } = inspectProviderCallbacks({
			providers: { mobile: provider },
			mode: "live",
			baseURL: testContext.baseURL,
		});
		expect(callbacks.map((callback) => callback.name)).toEqual(
			expect.arrayContaining(["stk", "c2bValidation", "c2bConfirmation"]),
		);
		const paths = callbacks.map(({ url }) =>
			url.slice(testContext.baseURL.length),
		);
		expect(paths).toContain("/providers/mobile/c2b/confirmation");
		for (const path of [
			...paths,
			"/payment_intents/callback",
			"/providers/daraja/c2b/validation",
			"/providers/daraja/c2b/confirmation",
		]) {
			expect(mounted).not.toContain(path);
			expect(document.paths[path]).toBeUndefined();
			expect(matchMutation("POST", path)).toBeNull();
		}
	});

	test("keeps server-only routes and the Daraja callbacks off the router's /reference page", async () => {
		const response = await router(testContext).handler(
			new Request(`${testContext.baseURL}/reference`),
		);
		const html = await response.text();

		expect(response.status).toBe(200);
		expect(html).toContain('"/checkout/sessions/public/:token"');
		expect(html).not.toContain('"/checkout/sessions"');
		expect(html).not.toContain('"/payment_intents/callback"');
		expect(html).not.toContain('"/providers/daraja/c2b/validation"');
		expect(html).not.toContain('"/providers/daraja/c2b/confirmation"');
	});

	test("stamps the resolved API version into info and servers", () => {
		expect(document.openapi).toBe("3.1.0");
		expect(document.info.version).toBe(VERSION);
		expect(document.info["x-senly-api-version"]).toBe(VERSION);
		expect(document.info.title).toBe("Acme API");
		expect(document.servers).toEqual([
			{ url: "https://api.acme.test/api/billing" },
		]);
	});

	test("honours an explicitly requested version and rejects unknown ones", async () => {
		const explicit = await buildOpenApiDocument({
			ctx: testContext,
			version: VERSION,
			serverUrl: "https://sandbox.acme.test/api/billing",
		});

		expect(explicit.info.version).toBe(VERSION);
		expect(explicit.servers).toEqual([
			{ url: "https://sandbox.acme.test/api/billing" },
		]);

		await expect(
			buildOpenApiDocument({ ctx: testContext, version: "1999-01-01" }),
		).rejects.toThrow(/Invalid API version/);
	});

	test("is a pure function: two consecutive builds deep-equal", async () => {
		const first = await buildOpenApiDocument({ ctx: testContext });
		const second = await buildOpenApiDocument({ ctx: testContext });

		expect(second).toEqual(first);
		expect(Object.keys(second.paths)).toEqual(Object.keys(first.paths));
	});

	const errorBodySchema = z.object({
		content: z.object({
			"application/json": z.object({
				schema: z.object({
					properties: z.object({
						error: z.object({
							properties: z.object({
								type: z.object({ enum: z.array(z.string()).optional() }),
								code: z
									.object({ enum: z.array(z.string()).optional() })
									.optional(),
								param: z.unknown().optional(),
								location: z.unknown().optional(),
								errors: z.unknown().optional(),
							}),
							required: z.array(z.string()).optional(),
						}),
					}),
				}),
			}),
		}),
	});

	const errorResponses = operations.flatMap(({ operation }) =>
		Object.entries(operation.responses ?? {}).flatMap(([status, response]) => {
			const parsed = errorBodySchema.safeParse(response);
			return Number(status) >= 400 && parsed.success
				? [
						{
							operationId: operation.operationId,
							status,
							error:
								parsed.data.content["application/json"].schema.properties.error,
						},
					]
				: [];
		}),
	);

	test("documents each error type the server sends for that status", () => {
		const mismatched = errorResponses
			.filter(
				({ status, error }) =>
					JSON.stringify(error.properties.type.enum) !==
					JSON.stringify([apiErrorType(Number(status))]),
			)
			.map(
				({ operationId, status, error }) =>
					`${operationId} ${status}: ${JSON.stringify(error.properties.type.enum)}`,
			);

		expect(errorResponses.length).toBeGreaterThan(100);
		expect(mismatched).toEqual([]);
	});

	test("documents last_error.type with the lower-case error envelope types", () => {
		const enums: unknown[] = [];
		collectLastErrorTypeEnums(document, enums);

		expect(enums.length).toBeGreaterThan(0);
		for (const values of enums) {
			expect(values).toEqual([
				"invalid_request_error",
				"payment_error",
				"authentication_error",
				"rate_limit_error",
				"provider_error",
				"api_error",
			]);
		}
	});

	test("marks request_id required on every error body", () => {
		const missing = errorResponses
			.filter(({ error }) => !error.required?.includes("request_id"))
			.map(({ operationId, status }) => `${operationId} ${status}`);

		expect(missing).toEqual([]);
	});

	test("documents the code the server sends for an unexpected failure", () => {
		const codes = new Set(
			errorResponses
				.filter(({ status }) => status === "500")
				.flatMap(({ error }) => error.properties.code?.enum ?? []),
		);

		expect([...codes].sort()).toEqual([
			"DATABASE_TRANSACTIONS_REQUIRED",
			"INTERNAL_ERROR",
			"INTERNAL_SERVER_ERROR",
		]);
	});

	test("reports a reused invoice payment key with a different body as 422", () => {
		const statuses = errorResponses
			.filter(
				({ operationId, error }) =>
					operationId === "initiatePaymentByToken" &&
					error.properties.code?.enum?.includes("IDEMPOTENCY_KEY_REUSE"),
			)
			.map(({ status }) => status);
		expect(statuses).toEqual(["422"]);
	});

	test("documents 422 only for a request that parses but cannot be carried out", () => {
		expect(
			[
				...new Set(
					errorResponses
						.filter(({ status }) => status === "422")
						.flatMap(({ error }) => error.properties.code?.enum ?? []),
				),
			].sort(),
		).toEqual([
			"BENEFIT_INVALID_PROPERTIES",
			"DISCOUNT_NOT_APPLICABLE",
			"DISCOUNT_STACK_LIMIT_EXCEEDED",
			"IDEMPOTENCY_KEY_REUSE",
			"INVOICE_PAYMENT_AMOUNT_INVALID",
		]);
	});

	test("documents the 400 a malformed body gets on every operation that validates one", () => {
		const missing: string[] = [];

		for (const endpoint of routerEndpoints()) {
			if (
				endpoint.options.metadata?.hideFromReference === true ||
				!endpoint.options.metadata?.senly?.bodySchemaName
			) {
				continue;
			}
			const operationId = endpoint.options.operationId;
			const error = errorResponses.find(
				(row) => row.operationId === operationId && row.status === "400",
			)?.error;
			for (const code of ["VALIDATION_ERROR", "INVALID_JSON"]) {
				if (!error?.properties.code?.enum?.includes(code)) {
					missing.push(`${operationId} ${code}`);
				}
			}
			for (const field of ["param", "location", "errors"] as const) {
				if (!error?.properties[field]) missing.push(`${operationId} ${field}`);
			}
		}

		expect(missing).toEqual([]);
	});

	test("documents the shared errors on every operation and 415 on every body", () => {
		const missing = operations.flatMap(({ operation }) => [
			...["403", "429", "500", "503"].flatMap((status) =>
				operation.responses?.[status]
					? []
					: [`${operation.operationId} ${status}`],
			),
			...(operation.requestBody && !operation.responses?.["415"]
				? [`${operation.operationId} 415`]
				: []),
		]);

		expect(missing).toEqual([]);
	});

	test("documents the 400 INVALID_CURSOR on every list that takes starting_after", () => {
		const lists = routerEndpoints().filter((endpoint) => {
			const { metadata, query } = endpoint.options;
			const name = metadata?.senly?.querySchemaName;
			const schema = name
				? // SAFETY: route metadata holds the name `getSchemaNameForValue` returned for this query schema.
					getSchema(VERSION, name as Parameters<typeof getSchema>[1])
				: query;
			return (
				metadata?.hideFromReference !== true &&
				schema instanceof z.ZodObject &&
				"starting_after" in schema.shape
			);
		});
		const missing = lists.flatMap((endpoint) => {
			const operationId = endpoint.options.operationId;
			const error = errorResponses.find(
				(row) => row.operationId === operationId && row.status === "400",
			)?.error;
			return error?.properties.code?.enum?.includes("INVALID_CURSOR") &&
				error.properties.param
				? []
				: [operationId];
		});

		expect(lists.length).toBeGreaterThan(25);
		expect(missing).toEqual([]);
	});

	test.each([
		"creditPaymentReceipt",
		"resolvePaymentReceipt",
		"approveOperatorApproval",
	])("documents unverified receipt conflicts on %s", (operationId) => {
		const codes = errorResponses.find(
			(row) => row.operationId === operationId && row.status === "409",
		)?.error.properties.code?.enum;
		expect(codes).toContain("PAYMENT_RECEIPT_UNVERIFIED");
	});
	test.each(["payCheckoutSessionByToken", "initiatePaymentByToken"])(
		"lists every code %s returns",
		(operationId) => {
			const codes = (status: string) =>
				errorResponses.find(
					(row) => row.operationId === operationId && row.status === status,
				)?.error.properties.code?.enum;

			expect(codes("400")).toEqual(
				expect.arrayContaining([
					"PHONE_NUMBER_REQUIRED",
					"INVALID_PHONE_NUMBER",
					"INVALID_JSON",
				]),
			);
			expect(codes("409")).toEqual(
				expect.arrayContaining(["PAYMENT_INTENT_ALREADY_PROCESSING"]),
			);
		},
	);

	test("documents INVALID_JSON on every operation that accepts a JSON requestBody", () => {
		const missing: string[] = [];
		for (const { operation } of operations) {
			if (!operation.requestBody) continue;
			const error = errorResponses.find(
				(row) =>
					row.operationId === operation.operationId && row.status === "400",
			)?.error;
			if (!error?.properties.code?.enum?.includes("INVALID_JSON")) {
				missing.push(operation.operationId);
			}
		}

		expect(missing).toEqual([]);
	});

	test("documents Idempotency-Key errors and header on createCreditNote", () => {
		const op = operations.find(
			({ operation }) => operation.operationId === "createCreditNote",
		)?.operation;
		expect(op?.parameters).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: "Idempotency-Key",
					in: "header",
					required: true,
				}),
			]),
		);
		const codes = errorResponses.find(
			(row) => row.operationId === "createCreditNote" && row.status === "400",
		)?.error.properties.code?.enum;
		expect(codes).toEqual(
			expect.arrayContaining([
				"IDEMPOTENCY_KEY_REQUIRED",
				"IDEMPOTENCY_KEY_TOO_LONG",
			]),
		);
	});

	test("allows arbitrary JSON values in every documented response metadata object", () => {
		const narrowed: string[] = [];
		collectNarrowedMetadata(document.paths, "paths", narrowed);

		expect(narrowed).toEqual([]);
	});

	test("emits portable JSON Schema patterns without lookarounds or Unicode property escapes", () => {
		const patterns: string[] = [];
		collectPatterns(document, patterns);

		expect(patterns.length).toBeGreaterThan(0);
		const nonPortable = patterns.filter((pattern) =>
			/\(\?[=!<]|\\p\{/.test(pattern),
		);
		expect(nonPortable).toEqual([]);
	});

	test("validates redirect paths with portable rules", () => {
		expect(redirectPathSchema.safeParse("/").success).toBe(true);
		expect(
			redirectPathSchema.safeParse("/checkout/success?a=1#done").success,
		).toBe(true);
		for (const invalid of [
			"",
			"checkout/success",
			"//evil.example",
			"/\\evil.example",
			"/checkout\\evil",
			"/checkout\nsuccess",
			"/checkout\u0000success",
			"/checkout\u0085success",
		]) {
			expect(redirectPathSchema.safeParse(invalid).success).toBe(false);
		}
	});
});

const webhookOperation = z.object({
	post: z.object({
		operationId: z.string(),
		tags: webhookTags,
		requestBody: z.object({
			required: z.literal(true),
			content: z.object({
				"application/json": z.object({
					schema: z.object({
						required: z.array(z.string()),
						properties: z.object({
							type: z.object({ const: z.string() }),
							data: z.looseObject({
								properties: z.record(z.string(), z.unknown()).optional(),
							}),
						}),
					}),
				}),
			}),
		}),
	}),
});

const webhookPost = (source: OpenApiDocument, type: string) => {
	const { post } = webhookOperation.parse(source.webhooks[type]);
	return { ...post, body: post.requestBody.content["application/json"].schema };
};

describe("buildOpenApiDocument webhooks", () => {
	test("documents one webhook for every core event type", () => {
		expect(Object.keys(document.webhooks)).toEqual(
			Object.values(EventsEnum).sort((left, right) =>
				left.localeCompare(right),
			),
		);
		expect(document.tags.map((tag) => tag.name)).toContain("Webhook Events");
	});

	test("documents invoice.paid data as the Invoice component plus has_more_lines", () => {
		const { body, operationId, tags } = webhookPost(document, "invoice.paid");

		expect(operationId).toBe("webhook_invoice_paid");
		expect(tags).toEqual(["Webhook Events"]);
		expect(body.properties.type.const).toBe("invoice.paid");
		expect(body.required).toContain("data");
		expect(body.properties.data.properties?.invoice).toEqual({
			allOf: [
				{ $ref: "#/components/schemas/Invoice" },
				{
					type: "object",
					properties: { has_more_lines: { type: "boolean" } },
					required: ["has_more_lines"],
				},
			],
		});
		expect(document.components.schemas).toHaveProperty("Invoice");
	});

	test("documents plugin events sent to webhooks and leaves out the rest", async () => {
		const ledgerSync: Pick<ResolvedSenlyPlugin, "id" | "namespace" | "events"> =
			{
				id: "ledger-sync",
				namespace: "ledgerSync",
				events: {
					synced: {
						name: "ledger.synced",
						schema: z.object({ batch_id: z.string() }),
						webhook: true,
					},
					drafted: {
						name: "ledger.drafted",
						schema: z.object({ batch_id: z.string() }),
					},
				},
			};

		const pluginDocument = await buildOpenApiDocument({
			// SAFETY: the generator reads only each resolved plugin's events.
			ctx: { ...testContext, plugins: [ledgerSync as ResolvedSenlyPlugin] },
		});
		const { body, operationId } = webhookPost(pluginDocument, "ledger.synced");

		expect(operationId).toBe("webhook_ledger_synced");
		expect(body.properties.data.properties).toEqual({
			batch_id: { type: "string" },
		});
		expect(pluginDocument.webhooks).not.toHaveProperty(["ledger.drafted"]);
	});
});

describe("listApiVersions", () => {
	test("reports every registered version and the current one", () => {
		const { versions, current } = listApiVersions();

		expect(versions).toEqual([VERSION, "2026-12-27"]);
		expect(current).toBe("2026-12-27");
	});

	test("drops deprecated versions and lands current on the newest live one", () => {
		const { versions, current } = listApiVersions({
			"2025-01-01": { deprecated: true },
			"2026-08-27": { deprecated: false },
			"2027-01-01": { deprecated: true },
		});

		expect(versions).toEqual(["2026-08-27"]);
		expect(current).toBe("2026-08-27");
	});

	test("documents the selected currency and attempt flow enums even when the server uses the other pin", async () => {
		const latest = await buildOpenApiDocument({
			ctx: testContext,
			version: "2026-12-27",
		});
		for (const source of [latest, document]) {
			const legacy = source.info.version === VERSION;
			const currencies = legacy ? ["KES", "USD"] : Object.values(Currency);
			const flows = ["PUSH_PROMPT", "PAYER_TRANSFER", "UNSOLICITED"];
			if (!legacy) flows.push("HOSTED", "POPUP");
			const res = pathItem(source, "/payment_intents").post?.responses;
			const fields = [
				"201",
				"content",
				"application/json",
				"schema",
				"properties",
			];
			expect(res).toHaveProperty([...fields, "currency", "enum"], currencies);
			expect(res).toHaveProperty(
				[...fields, "latest_attempt", "properties", "flow", "enum"],
				flows,
			);
			expect(source.components.schemas).toHaveProperty(
				["PriceCreate", "properties", "currency", "enum"],
				currencies,
			);
		}
	});

	test("documents the saved payment network only for the portal version that returns it", async () => {
		const latest = await buildOpenApiDocument({
			ctx: testContext,
			version: "2026-12-27",
		});
		for (const source of [document, latest]) {
			const created = at(
				pathItem(source, "/customer_portal/{token}/payment_methods").post,
				"responses",
				"201",
				"content",
				"application/json",
				"schema",
			);
			const ref = at(created, "$ref");
			const schema = isString(ref)
				? source.components.schemas[ref.slice("#/components/schemas/".length)]
				: created;
			expect(schema).toHaveProperty(["properties", "phone_number"]);
			const network = at(schema, "properties", "network");
			if (source.info.version === VERSION) {
				expect(network).toBeUndefined();
			} else {
				expect(network).toMatchObject({
					properties: {
						id: { type: "string" },
						label: { type: "string" },
						currency: { enum: Object.values(Currency) },
					},
					required: ["id", "label"],
				});
			}
		}
	});

	test("only offers versions the generator can actually build", async () => {
		const { versions, current } = listApiVersions();

		expect(versions.length).toBeGreaterThan(0);
		expect(versions).toContain(current);

		for (const version of versions) {
			const built = await buildOpenApiDocument({ ctx: testContext, version });

			expect(built.info.version).toBe(version);
			expect(() => assertNoDanglingRefs(built)).not.toThrow();
		}
	});
});
