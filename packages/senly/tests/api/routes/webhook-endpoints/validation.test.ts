import { describe, expect, test } from "vitest";

import { router } from "@/core/api";
import type { JsonValue } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const VERSION = "2026-11-26";
const UUID = "01a17e77-ad88-7df2-8959-8b82e2ba9e5c";

const testContext: PaymentContext = {
	...partialFake<PaymentContext>({
		appName: "Acme",
		baseURL: "https://api.acme.test/api/billing",
		tunnelURL: "",
		version: "0.0.0-test",
		pluginNamespaces: {},
		pluginEvents: {
			"better-auth": {
				customerLinked: { name: "better_auth.customer_linked", webhook: true },
			},
		},
		internalAdapter: {
			findWebhookEndpointByUrl: async () => ({ id: `we_${UUID}` }),
			findWebhookEndpointById: async () => null,
		},
		options: {
			appName: "Acme",
			baseURL: "https://api.acme.test",
			basePath: "/api/billing",
			version: VERSION,
			rateLimit: { enabled: false },
		},
	}),
	paymentRegistry: createTestPaymentRegistry(),
};

const { handler } = router(testContext, { routeServerOnly: "all" });

const send = async (
	method: "POST" | "PUT",
	path: string,
	body: Record<string, JsonValue>,
) => {
	const response = await handler(
		new Request(`https://api.acme.test/api/billing${path}`, {
			method,
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
	return { status: response.status, body: await response.json() };
};

describe("webhook endpoint request validation", () => {
	test("names the array index of an unknown event without listing every event", async () => {
		const { status, body } = await send("POST", "/webhook-endpoints", {
			url: "https://hooks.example.com/senly",
			enabled_events: ["payment_intent.succeeded", "checkout_session.*"],
			api_version: VERSION,
		});

		expect(status).toBe(400);
		expect(body.error).toMatchObject({
			code: "INVALID_EVENT_TYPE",
			message:
				"'checkout_session.*' is not a known event type. Wildcards are not supported. List each event by name, for example 'checkout_session.created'.",
			param: "enabled_events[1]",
			location: "body",
		});
	});

	test("lets a plugin event sent to webhooks through to the URL lookup on create", async () => {
		const { status, body } = await send("POST", "/webhook-endpoints", {
			url: "https://hooks.example.com/senly",
			enabled_events: ["better_auth.customer_linked"],
			api_version: VERSION,
		});

		expect(status).toBe(409);
		expect(body.error.code).toBe("DUPLICATE_WEBHOOK_URL");
	});

	test("checks events on update before looking up the endpoint", async () => {
		const unknown = await send("PUT", `/webhook-endpoints/we_${UUID}`, {
			enabled_events: ["better_auth.unknown"],
		});
		const plugin = await send("PUT", `/webhook-endpoints/we_${UUID}`, {
			enabled_events: ["better_auth.customer_linked"],
		});

		expect(unknown.status).toBe(400);
		expect(unknown.body.error).toMatchObject({
			param: "enabled_events[0]",
			location: "body",
		});
		expect(unknown.body.error.context).toBeUndefined();
		expect(plugin.status).toBe(404);
	});

	test.each(["not-a-version", "2026-08-28", "", "constructor", "toString"])(
		"refuses the unknown api_version %j on create with INVALID_API_VERSION",
		async (apiVersion) => {
			const { status, body } = await send("POST", "/webhook-endpoints", {
				url: "https://hooks.example.com/senly",
				enabled_events: ["payment_intent.succeeded"],
				api_version: apiVersion,
			});

			expect(status).toBe(400);
			expect(body.error).toMatchObject({
				code: "INVALID_API_VERSION",
				param: "api_version",
				location: "body",
			});
		},
	);

	test.each(["not-a-version", "2026-08-28", "", "constructor", "toString"])(
		"refuses the unknown api_version %j on update before looking up the endpoint",
		async (apiVersion) => {
			const { status, body } = await send(
				"PUT",
				`/webhook-endpoints/we_${UUID}`,
				{ api_version: apiVersion },
			);

			expect(status).toBe(400);
			expect(body.error).toMatchObject({
				code: "INVALID_API_VERSION",
				param: "api_version",
				location: "body",
			});
		},
	);

	test("lets a shipped api_version on update through to the endpoint lookup", async () => {
		const { status } = await send("PUT", `/webhook-endpoints/we_${UUID}`, {
			api_version: VERSION,
		});

		expect(status).toBe(404);
	});

	test.each([
		["https://localhost/x", "localhost"],
		["https://127.0.0.1/x", "127.0.0.1"],
		["https://hooks.local/x", "hooks.local"],
	])("rejects the local destination %s on create", async (url, host) => {
		const { status, body } = await send("POST", "/webhook-endpoints", {
			url,
			enabled_events: ["payment_intent.succeeded"],
			api_version: VERSION,
		});

		expect(status).toBe(400);
		expect(body.error.param).toBe("url");
		expect(body.error.message).toContain(host);
	});

	test("rejects a private IP destination on update", async () => {
		const { status, body } = await send(
			"PUT",
			`/webhook-endpoints/we_${UUID}`,
			{
				url: "https://10.0.0.5/hooks",
			},
		);

		expect(status).toBe(400);
		expect(body.error.param).toBe("url");
		expect(body.error.message).toContain("10.0.0.5");
	});
});
