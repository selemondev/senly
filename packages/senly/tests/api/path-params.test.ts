import { describe, expect, test } from "vitest";
import type * as z from "zod";

import { createPaymentEndpoint, getRouterEndpoints, router } from "@/core/api";
import {
	addPortalSessionPrefix,
	addPrefix,
	PREFIXES,
	PUBLIC_ID_PREFIXES,
	stripPrefix,
} from "@/core/db/utils";
import { paymentIntentRetrieveRequestSchema } from "@/core/schemas";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import { publicIdSchema } from "@/core/utils/public-id";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const VERSION = "2026-11-26";
const UUID = "01a17e77-ad88-7df2-8959-8b82e2ba9e5c";

const testContext = partialFake<PaymentContext>({
	appName: "Acme",
	baseURL: "https://api.acme.test/api/billing",
	tunnelURL: "",
	version: "0.0.0-test",
	pluginNamespaces: {},
	paymentRegistry: createTestPaymentRegistry(),
	options: {
		appName: "Acme",
		baseURL: "https://api.acme.test",
		basePath: "/api/billing",
		version: VERSION,
		rateLimit: { enabled: false },
	},
});

describe("path param validation", () => {
	const { handler } = router(testContext, { routeServerOnly: "all" });

	test.each([
		["payment_intents", "pi_doesnotexist", "pi"],
		["payment_intents", "doesnotexist", "pi"],
		["payment_intents", `cus_${UUID}`, "pi"],
		["payment_intents", `PI_${UUID}`, "pi"],
		["prices", "price_doesnotexist", "price"],
		["prices", "price_dead", "price"],
	])(
		"answers GET /%s/%s with a 400 validation error",
		async (resource, id, prefix) => {
			const response = await handler(
				new Request(`https://api.acme.test/api/billing/${resource}/${id}`),
			);

			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({
				error: {
					type: "invalid_request_error",
					code: "VALIDATION_ERROR",
					status: 400,
					message: `id: Expected a Senly ID like ${prefix}_<uuid>.`,
					param: "id",
					location: "path",
					errors: [
						{
							param: "id",
							location: "path",
							message: `id: Expected a Senly ID like ${prefix}_<uuid>.`,
						},
					],
					request_id: response.headers.get("X-Request-Id"),
					timestamp: expect.any(Number),
					action:
						"Correct the field named in param, and every field listed in errors, before sending the request again.",
					agent: {
						retry: "none",
						needs_customer: false,
						instruction:
							"Do not repeat the request as sent; correct the value named in param, then send it again.",
					},
				},
			});
		},
	);

	test("hands the handler a well-formed id", async () => {
		let received: string | undefined;
		const endpoint = createPaymentEndpoint(
			"/payment_intents/:id",
			{ method: "GET", params: paymentIntentRetrieveRequestSchema },
			async (ctx) => {
				received = ctx.params.id;
				return {};
			},
		);

		await endpoint({
			params: { id: `pi_${UUID}` },
			context: partialFake<PaymentRequestContext>({
				options: { version: VERSION },
			}),
		});

		expect(received).toBe(`pi_${UUID}`);
	});
});

type RouterEndpoint = {
	path: string;
	options: { method?: unknown; params?: z.ZodObject };
};

const NON_SENLY_ID_PARAMS: ReadonlySet<string> = new Set([
	"token",
	"external_id",
	"key",
]);

const RESOURCE_BY_SEGMENT = new Map<string, keyof typeof PREFIXES>([
	["sessions", "checkout_sessions"],
	["identities", "agent_identities"],
	["policies", "agent_authorization_policies"],
	["quotes", "agent_quotes"],
	["orders", "agent_orders"],
	["files", "benefit_files"],
	["activations", "license_key_activations"],
	["seats", "subscription_seats"],
	["meter_events", "usage_events"],
	["webhook-endpoints", "webhook_endpoints"],
	["webhook-deliveries", "webhook_deliveries"],
]);

const isResource = (segment: string): segment is keyof typeof PREFIXES =>
	segment in PREFIXES;

const sampleIdOf = (segments: string[], index: number): string | null => {
	const owner = segments[index - 1] ?? "";
	const portal = owner === "sessions" ? segments[index - 2] : undefined;
	if (portal === "customer_portal") {
		return addPortalSessionPrefix("billing", UUID);
	}
	if (portal === "portal") return addPortalSessionPrefix("benefits", UUID);
	const resource = RESOURCE_BY_SEGMENT.get(owner) ?? owner;
	if (!isResource(resource)) return null;
	return resource === "invoice_line_items"
		? addPrefix(resource, "1")
		: addPrefix(resource, UUID);
};

describe("mounted routes", () => {
	const endpoints = Object.values(getRouterEndpoints(testContext)).filter(
		(value): value is RouterEndpoint =>
			value instanceof Function && "path" in value && "options" in value,
	);
	const idParams: {
		route: string;
		sampleId: string | null;
		schema: z.ZodType | undefined;
	}[] = [];
	for (const endpoint of endpoints) {
		const segments = endpoint.path.split("/");
		for (const [index, segment] of segments.entries()) {
			const name = segment.startsWith(":") ? segment.slice(1) : undefined;
			if (!name || NON_SENLY_ID_PARAMS.has(name)) continue;
			idParams.push({
				route: `${String(endpoint.options.method)} ${endpoint.path} :${name}`,
				sampleId: sampleIdOf(segments, index),
				schema: endpoint.options.params?.shape[name],
			});
		}
	}

	test("declare an id schema for every Senly id path param", () => {
		expect(
			idParams.flatMap(({ route, schema }) => (schema ? [] : [route])),
		).toEqual([]);
	});

	test("reject a known prefix followed by anything but a uuid", () => {
		const accepted = idParams.flatMap(({ route, schema }) =>
			PUBLIC_ID_PREFIXES.flatMap((prefix) =>
				schema?.safeParse(`${prefix}_dead`).success
					? [`${route} accepts ${prefix}_dead`]
					: [],
			),
		);

		expect(accepted).toEqual([]);
	});

	test("accept an id of the resource the path names", () => {
		const rejected = idParams.flatMap(({ route, sampleId, schema }) => {
			if (sampleId === null) return [`${route} names no known resource`];
			return schema?.safeParse(sampleId).success
				? []
				: [`${route} rejects ${sampleId}`];
		});

		expect(rejected).toEqual([]);
	});
});

describe("publicIdSchema", () => {
	test("names the expected shape when the prefix already matches", () => {
		expect(
			publicIdSchema("cus").safeParse("cus_nope").error?.issues[0],
		).toMatchObject({
			message: "Expected a Senly ID like cus_<uuid>.",
		});
	});

	test.each(
		PUBLIC_ID_PREFIXES.filter(
			(prefix) => prefix !== PREFIXES.invoice_line_items,
		),
	)("accepts only %s ids the database layer can strip to a uuid", (prefix) => {
		const schema = publicIdSchema(prefix);

		expect(stripPrefix(schema.parse(`${prefix}_${UUID}`))).toBe(UUID);
		expect(stripPrefix(schema.parse(`${prefix}_${UUID.toUpperCase()}`))).toBe(
			UUID,
		);
		expect(schema.safeParse(`${prefix.toUpperCase()}_${UUID}`).success).toBe(
			false,
		);
	});
});

describe(`currency on the ${VERSION} wire`, () => {
	const { handler } = router(testContext, { routeServerOnly: "all" });

	test.each([
		[
			"prices",
			{ product_id: `prod_${UUID}`, unit_amount: 150_000, currency: "EUR" },
			"currency",
		],
		[
			"products",
			{
				name: "Pro",
				default_price_data: { unit_amount: 150_000, currency: "EUR" },
			},
			"default_price_data.currency",
		],
	])("refuses POST /%s with currency EUR", async (resource, body, param) => {
		const response = await handler(
			new Request(`https://api.acme.test/api/billing/${resource}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
		);

		expect(response.status).toBe(400);
		const { error } = await response.json();
		expect(error.code).toBe("VALIDATION_ERROR");
		expect(error.errors).toContainEqual(
			expect.objectContaining({ param, location: "body" }),
		);
	});
});
