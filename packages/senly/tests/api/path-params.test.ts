import { describe, expect, test } from "vitest";
import type * as z from "zod";

import { createPaymentEndpoint, getRouterEndpoints, router } from "@/core/api";
import { addPrefix, PREFIXES, stripPrefix } from "@/core/db/utils";
import { paymentIntentRetrieveRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { publicIdSchema } from "@/core/utils/public-id";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const VERSION = "2026-11-26";
const UUID = "01a17e77-ad88-7df2-8959-8b82e2ba9e5c";

// SAFETY: with rate limiting off, a malformed id is rejected before anything reads the database or Redis.
const testContext = {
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
} as unknown as PaymentContext;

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
			context: { options: { version: VERSION } } as never,
		});

		expect(received).toBe(`pi_${UUID}`);
	});
});

type RouterEndpoint = {
	path: string;
	options: { method?: unknown; params?: z.ZodObject };
};

const NON_SENLY_ID_PARAMS: Record<string, true> = {
	token: true,
	external_id: true,
	key: true,
};

const RESOURCE_BY_SEGMENT: Record<string, keyof typeof PREFIXES> = {
	sessions: "checkout_sessions",
	identities: "agent_identities",
	policies: "agent_authorization_policies",
	quotes: "agent_quotes",
	orders: "agent_orders",
	files: "benefit_files",
	activations: "license_key_activations",
	seats: "subscription_seats",
	meter_events: "usage_events",
	"webhook-endpoints": "webhook_endpoints",
	"webhook-deliveries": "webhook_deliveries",
};

const isResource = (segment: string): segment is keyof typeof PREFIXES =>
	segment in PREFIXES;

describe("mounted routes", () => {
	const endpoints = Object.values(getRouterEndpoints(testContext)).filter(
		(value): value is RouterEndpoint =>
			typeof value === "function" && "path" in value && "options" in value,
	);
	const idParams: {
		route: string;
		resource: string;
		schema: z.ZodType | undefined;
	}[] = [];
	for (const endpoint of endpoints) {
		const segments = endpoint.path.split("/");
		for (const [index, segment] of segments.entries()) {
			const name = segment.startsWith(":") ? segment.slice(1) : undefined;
			if (!name || NON_SENLY_ID_PARAMS[name]) continue;
			const owner = segments[index - 1] ?? "";
			idParams.push({
				route: `${String(endpoint.options.method)} ${endpoint.path} :${name}`,
				resource:
					owner === "sessions" && segments[index - 2] === "customer_portal"
						? "customer_portal_sessions"
						: owner === "sessions" && segments[index - 2] === "portal"
							? "benefit_portal_sessions"
							: (RESOURCE_BY_SEGMENT[owner] ?? owner),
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
			Object.values(PREFIXES).flatMap((prefix) =>
				schema?.safeParse(`${prefix}_dead`).success
					? [`${route} accepts ${prefix}_dead`]
					: [],
			),
		);

		expect(accepted).toEqual([]);
	});

	test("accept an id of the resource the path names", () => {
		const rejected = idParams.flatMap(({ route, resource, schema }) => {
			if (!resource || !isResource(resource)) {
				return [`${route} names no known resource (${resource})`];
			}
			const id =
				resource === "invoice_line_items"
					? addPrefix(resource, "1")
					: addPrefix(resource, UUID);
			return schema?.safeParse(id).success ? [] : [`${route} rejects ${id}`];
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
		Object.values(PREFIXES).filter(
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
