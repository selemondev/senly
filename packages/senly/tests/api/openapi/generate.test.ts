/**
 * Contract tests for Senly's own OpenAPI generator. Each assertion pins one
 * behaviour better-call's built-in `generator()` got wrong: dropped
 * PUT/PATCH/DELETE endpoints, colliding same-path methods, rou3 `:id` syntax
 * leaking into the document, `operationId` read from the wrong place, an
 * always-empty `components.schemas`, and a module-level accumulator that made
 * consecutive calls diverge.
 */

import { describe, expect, test } from "vitest";

import { getRouterEndpoints } from "@/core/api";
import type { OpenApiDocument } from "@/core/api/openapi/generate";
import {
	assertNoDanglingRefs,
	buildOpenApiDocument,
	listApiVersions,
} from "@/core/api/openapi/generate";
import type { PaymentContext } from "@/core/types/context";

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

	test("assertNoDanglingRefs rejects a document with a missing component", () => {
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

		expect(() => assertNoDanglingRefs(broken)).toThrow(/NotGenerated/);
	});

	test("excludes SERVER_ONLY endpoints that the router still mounts", () => {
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

		expect(document.paths["/payment_intents/callback"]).toBeUndefined();
		expect(document.paths["/providers/daraja/c2b/validation"]).toBeUndefined();
		expect(
			document.paths["/providers/daraja/c2b/confirmation"],
		).toBeUndefined();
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
});
