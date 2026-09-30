/**
 * Contract tests for Senly's own OpenAPI generator. Each assertion pins one
 * behaviour better-call's built-in `generator()` got wrong: dropped
 * PUT/PATCH/DELETE endpoints, colliding same-path methods, rou3 `:id` syntax
 * leaking into the document, `operationId` read from the wrong place, an
 * always-empty `components.schemas`, and a module-level accumulator that made
 * consecutive calls diverge.
 */

import { SenlyError } from "@senly/errors";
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
import type { PaymentContext } from "@/core/types/context";
import { getSchema, getSchemaNameForComponent } from "@/core/utils/schemas";

const VERSION = "2026-08-27";

/**
 * The generator reads exactly four context fields, so the document is built
 * from the real endpoint tree and the real schema registry without booting a
 * database or Redis.
 * SAFETY: intentional partial context — `buildOpenApiDocument` touches only
 * `options`, `appName`, `baseURL` and `pluginNamespaces`.
 */
const testContext = {
	appName: "Acme",
	baseURL: "https://api.acme.test/api/billing",
	tunnelURL: "",
	version: "0.0.0-test",
	pluginNamespaces: {},
	options: {
		appName: "Acme",
		baseURL: "https://api.acme.test",
		basePath: "/api/billing",
		version: VERSION,
	},
} as unknown as PaymentContext;

type Operation = {
	operationId: string;
	summary?: string;
	description?: string;
	tags?: string[];
	parameters?: { name: string; in: string }[];
	requestBody?: unknown;
	responses?: Record<string, unknown>;
};

/**
 * SAFETY: `OpenApiDocument.paths` is deliberately `Record<string, unknown>` so
 * the connector can serialize it without depending on operation internals; the
 * generator always emits each path item as a `method -> operation` record.
 */
const pathItem = (
	source: OpenApiDocument,
	template: string,
): Record<string, Operation> =>
	(source.paths[template] ?? {}) as Record<string, Operation>;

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

const collectRefs = (node: unknown, out: Set<string>) => {
	if (Array.isArray(node)) {
		for (const item of node) {
			collectRefs(item, out);
		}
		return;
	}

	if (typeof node !== "object" || node === null) {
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

type RouterEndpoint = {
	path: string;
	options: {
		method?: unknown;
		body?: unknown;
		operationId?: string;
		metadata?: {
			SERVER_ONLY?: boolean;
			senly?: { bodySchemaName?: string };
			openapi?: { requestBody?: unknown };
		};
	};
};

/**
 * SAFETY: better-call endpoints are callable objects carrying the `path` and
 * `options` the route declared — exactly the fields the generator reads, so
 * these assertions read the same source of truth the generator does.
 */
const routerEndpoints = (): RouterEndpoint[] =>
	Object.values(getRouterEndpoints(testContext)).filter(
		(value): value is RouterEndpoint =>
			typeof value === "function" && "path" in value && "options" in value,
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

const document = await buildOpenApiDocument({ ctx: testContext });
const operations = readOperations(document);

describe("buildOpenApiDocument", () => {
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
		// `retrieveCustomer` is declared at the endpoint's top level, never
		// inside `metadata.openapi` — the only place better-call looked.
		expect(pathItem(document, "/customers/{id}").get?.operationId).toBe(
			"retrieveCustomer",
		);
	});

	test("carries the endpoint's openapi metadata through verbatim", () => {
		const declared = Object.values(getRouterEndpoints(testContext)).find(
			(endpoint) =>
				typeof endpoint === "function" &&
				"options" in endpoint &&
				// SAFETY: endpoint options are the better-call options object.
				(endpoint.options as { operationId?: string }).operationId ===
					"createCheckoutSession",
		);

		expect(declared).toBeDefined();
		// SAFETY: guarded above; the endpoint declares `metadata.openapi`.
		const source = (
			declared as {
				options: {
					metadata: {
						openapi: {
							summary: string;
							description: string;
							requestBody: unknown;
							responses: Record<string, unknown>;
						};
					};
				};
			}
		).options.metadata.openapi;
		const emitted = pathItem(document, "/checkout/sessions").post;

		expect(emitted?.summary).toBe(source.summary);
		expect(emitted?.description).toBe(source.description);
		// Deep equality covers the media-type `example` payloads, which the
		// reference playground renders as the pre-filled request body.
		expect(emitted?.requestBody).toEqual(source.requestBody);
		expect(emitted?.responses).toEqual(source.responses);
		expect(JSON.stringify(emitted?.requestBody)).toContain('"example"');
	});

	test("synthesizes a request body from the schema the endpoint validates", () => {
		// Neither endpoint hand-wrote `metadata.openapi.requestBody`, so both
		// rendered in the reference with no body and an empty playground.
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

		// A `$ref` the components block does not answer renders as an empty
		// schema, so the referenced body has to be the real thing.
		expect(document.components.schemas.RefundCreateRequest).toMatchObject({
			type: "object",
			required: ["payment_intent_id"],
			properties: {
				payment_intent_id: { type: "string" },
				amount: { type: "integer" },
			},
		});
	});

	test("marks a body required only when the schema refuses an absent one", () => {
		// `refundProcessRequestSchema` accepts `undefined`, so the body is
		// omittable and must not be advertised as required.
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

	test("never overwrites a hand-written requestBody", () => {
		const endpoint = routerEndpoint("createCheckoutSession");

		// Synthesis would otherwise have fired here: the endpoint's body schema
		// is registered, so the runtime options recorded its export name.
		expect(endpoint.options.metadata?.senly?.bodySchemaName).toBe(
			"CheckoutSessionCreateRequestSchema",
		);

		const emitted = pathItem(document, "/checkout/sessions").post?.requestBody;

		expect(emitted).toEqual(endpoint.options.metadata?.openapi?.requestBody);
		expect(JSON.stringify(emitted)).not.toContain("#/components/schemas/");
	});

	test("documents a body for every operation whose endpoint validates one", () => {
		const missing: string[] = [];
		let covered = 0;

		for (const endpoint of routerEndpoints()) {
			if (
				!endpoint.options.metadata?.senly?.bodySchemaName ||
				endpoint.options.metadata.SERVER_ONLY === true
			) {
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
		// Guards the assertion against going vacuous if the seam is removed.
		expect(covered).toBeGreaterThan(40);
	});

	test("reads the recorded schema name, never re-validating at the endpoint", () => {
		const endpoint = routerEndpoint("createRefund");

		// The version middleware owns runtime body validation, so a registered
		// body schema MUST stay erased to `z.any()` on the endpoint. The
		// generator documents it from the recorded export name instead.
		expect(endpoint.options.body).toBeInstanceOf(z.ZodAny);
		expect(endpoint.options.metadata?.senly?.bodySchemaName).toBe(
			"refundCreateRequestSchema",
		);
	});

	test("never documents a default it computed from the clock", () => {
		// `usageEventCreateSchema.timestamp` is `.default(() => new Date())` and
		// zod evaluates that getter while converting, so emitting the value
		// would document the moment of generation as the field's default — and
		// make two builds of the same document differ.
		const usageEvent = document.components.schemas.UsageEventCreate;

		expect(usageEvent).toHaveProperty("properties.timestamp", {});
		// The literal default next to it is a real constant and stays.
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

		const declared = document.tags.map((tag) => tag.name);

		expect(declared).toEqual(
			[...used].sort((left, right) => left.localeCompare(right)),
		);
		expect(declared).not.toContain("Default");
		expect(declared).toContain("Customers");
	});

	test("derives tag and path parameters for an endpoint declaring neither", async () => {
		// SAFETY: same intentional partial context as `testContext`, plus one
		// plugin namespace mounted the way a real plugin mounts routes; the
		// endpoint deliberately declares no `tags` and no `parameters`.
		const withPlugin = {
			...testContext,
			pluginNamespaces: {
				demo: {
					retrieveWidget: {
						path: "/demo_widgets/:widget_id",
						options: {
							method: "GET",
							operationId: "retrieveDemoWidget",
							metadata: {
								openapi: { description: "Retrieve a demo widget." },
							},
						},
					},
				},
			},
		} as unknown as PaymentContext;

		const pluginDocument = await buildOpenApiDocument({ ctx: withPlugin });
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

	test("populates components.schemas with no dangling $ref", () => {
		const names = Object.keys(document.components.schemas);

		expect(names.length).toBeGreaterThan(0);

		const refs = new Set<string>();
		collectRefs(document.paths, refs);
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

	test("reports a component with no registered schema instead of throwing", () => {
		// SAFETY: a name the schema registry does not export. `getSchema`
		// throws on it; the generator's guarded read must degrade to `null` so
		// the component is simply absent and the dangling-`$ref` check names
		// it, rather than turning the whole document into a 500.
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

	test("leaves out the Daraja callbacks the router serves over HTTP", () => {
		const mounted = Object.values(getRouterEndpoints(testContext)).flatMap(
			(endpoint) =>
				typeof endpoint === "function" &&
				"path" in endpoint &&
				typeof endpoint.path === "string"
					? [endpoint.path]
					: [],
		);

		// Guards against the assertion going vacuous if the routes are renamed.
		expect(mounted).toContain("/payment_intents/callback");
		expect(mounted).toContain("/providers/daraja/c2b/validation");
		expect(mounted).toContain("/providers/daraja/c2b/confirmation");

		expect(document.paths["/payment_intents/callback"]).toBeUndefined();
		expect(document.paths["/providers/daraja/c2b/validation"]).toBeUndefined();
		expect(
			document.paths["/providers/daraja/c2b/confirmation"],
		).toBeUndefined();
	});

	test("keeps the Daraja callbacks off the router's /reference page", async () => {
		const response = await router(testContext).handler(
			new Request(`${testContext.baseURL}/reference`),
		);
		const html = await response.text();

		expect(response.status).toBe(200);
		// Guards against the page rendering no spec at all.
		expect(html).toContain('"/checkout/sessions"');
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
});

describe("listApiVersions", () => {
	test("reports every registered version and the current one", () => {
		const { versions, current } = listApiVersions();

		expect(versions).toContain(VERSION);
		expect(versions).toEqual([...versions].sort());
		expect(versions).toContain(current);
	});

	test("drops deprecated versions and lands current on the newest live one", () => {
		// The real registry is a compile-time constant with no registration
		// API, so passing a snapshot is the only way to reach the deprecated
		// branch without mutating module state.
		const { versions, current } = listApiVersions({
			"2025-01-01": { deprecated: true },
			"2026-08-27": { deprecated: false },
			"2027-01-01": { deprecated: true },
		});

		expect(versions).toEqual(["2026-08-27"]);
		expect(current).toBe("2026-08-27");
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
