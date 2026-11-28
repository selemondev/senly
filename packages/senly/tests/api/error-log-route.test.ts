import { describe, expect, test } from "vitest";

import { router } from "@/core/api";
import type { PaymentContext } from "@/core/types/context";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const BASE = "https://api.acme.test/api/billing";
const TOKEN = "cs_pub_9Vk2LeakCheckToken0123456789";

const logged: unknown[][] = [];
const record = (...args: unknown[]) => {
	logged.push(args);
};

// SAFETY: the router reads only these fields before a handler runs; with no database adapter the pay handler throws and answers through onError.
const testContext = {
	appName: "Acme",
	baseURL: BASE,
	tunnelURL: "",
	version: "0.0.0-test",
	pluginNamespaces: {},
	paymentRegistry: createTestPaymentRegistry(),
	logger: { error: record, warn: record, info: record, debug: record },
	options: {
		appName: "Acme",
		baseURL: "https://api.acme.test",
		basePath: "/api/billing",
		version: "2026-11-26",
		rateLimit: { enabled: false },
	},
} as unknown as PaymentContext;

describe("error logs for public checkout routes", () => {
	const { handler } = router(testContext, { routeServerOnly: "all" });

	test("a 500 on POST /checkout/sessions/public/:token/pay logs the route template and never the token", async () => {
		logged.length = 0;
		const response = await handler(
			new Request(`${BASE}/checkout/sessions/public/${TOKEN}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ phone_number: "254712345678" }),
			}),
		);

		expect(response.status).toBe(500);
		expect(logged.length).toBeGreaterThan(0);
		const lines = logged.map((args) =>
			JSON.stringify(args, (_key, value) =>
				value instanceof Error ? `${value.message} ${value.stack}` : value,
			),
		);
		expect(lines.some((line) => line.includes(TOKEN))).toBe(false);
		expect(lines.join("\n")).toContain(
			"POST /checkout/sessions/public/:token/pay",
		);
	});

	test("a 500 on POST /checkout/sessions/public/:token/currency logs the route template and never the token", async () => {
		logged.length = 0;
		const response = await handler(
			new Request(`${BASE}/checkout/sessions/public/${TOKEN}/currency`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ currency: "USD" }),
			}),
		);

		expect(response.status).toBe(500);
		expect(logged.length).toBeGreaterThan(0);
		const lines = logged.map((args) =>
			JSON.stringify(args, (_key, value) =>
				value instanceof Error ? `${value.message} ${value.stack}` : value,
			),
		);
		expect(lines.some((line) => line.includes(TOKEN))).toBe(false);
		expect(lines.join("\n")).toContain(
			"POST /checkout/sessions/public/:token/currency",
		);
	});

	test.each([
		[
			"GET",
			`/checkout/sessions/public/${TOKEN}`,
			"GET /checkout/sessions/public/:token",
		],
		[
			"POST",
			`/checkout/sessions/public/${TOKEN}/discount`,
			"POST /checkout/sessions/public/:token/discount",
		],
		[
			"GET",
			`/checkout/sessions/public/${TOKEN}/attempt`,
			"GET /checkout/sessions/public/:token/attempt",
		],
		[
			"GET",
			`/checkout/sessions/public/${TOKEN}/payment_options`,
			"GET /checkout/sessions/public/:token/payment_options",
		],
		["GET", `/pay/${TOKEN}`, "GET /pay/:token"],
		["GET", `/pay/${TOKEN}/attempt`, "GET /pay/:token/attempt"],
		["GET", `/pay/${TOKEN}/payment_options`, "GET /pay/:token/payment_options"],
		[
			"POST",
			`/checkout/sessions/public/${TOKEN}/attempt/report_transaction`,
			"POST /checkout/sessions/public/:token/attempt/report_transaction",
		],
		[
			"POST",
			`/pay/${TOKEN}/attempt/report_transaction`,
			"POST /pay/:token/attempt/report_transaction",
		],
		["POST", `/pay/${TOKEN}`, "POST /pay/:token"],
	])(
		"a 500 on %s logs the route template %s and never the secret token",
		async (method, path, expectedTemplate) => {
			logged.length = 0;
			const response = await handler(
				new Request(`${BASE}${path}`, {
					method,
					headers:
						method === "POST"
							? { "Content-Type": "application/json" }
							: undefined,
					body:
						method === "POST"
							? JSON.stringify(
									path.endsWith("/report_transaction")
										? { tx_id: "0xdeadbeef" }
										: path.endsWith("/discount")
											? { code: "SAVE10" }
											: { phone_number: "254712345678" },
								)
							: undefined,
				}),
			);
			expect(response.status).toBe(500);
			const lines = logged.map((args) =>
				JSON.stringify(args, (_key, value) =>
					value instanceof Error ? `${value.message} ${value.stack}` : value,
				),
			);
			expect(lines.some((line) => line.includes(TOKEN))).toBe(false);
			expect(lines.join("\n")).toContain(expectedTemplate);
		},
	);

	test("a 405 on a public token route returns the route template and never the secret token", async () => {
		const response = await handler(
			new Request(`${BASE}/checkout/sessions/public/${TOKEN}/payment_options`, {
				method: "DELETE",
			}),
		);
		expect(response.status).toBe(405);
		const body = await response.text();
		expect(body).not.toContain(TOKEN);
		expect(body).toContain("/checkout/sessions/public/:token/payment_options");
	});
});
