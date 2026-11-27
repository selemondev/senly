import { describe, expect, test } from "vitest";

import { getRouterEndpoints, router } from "@/core/api";
import {
	isPublicNoStorePath,
	withPublicNoStore,
} from "@/core/api/middlewares/public-no-store";
import type { PaymentContext } from "@/core/types/context";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const BASE = "https://api.acme.test/api/billing";

// SAFETY: the router reads only these fields before a handler runs; handlers that need the database fail and answer through onError.
const testContext = {
	appName: "Acme",
	baseURL: BASE,
	tunnelURL: "",
	version: "0.0.0-test",
	pluginNamespaces: {},
	paymentRegistry: createTestPaymentRegistry(),
	options: {
		appName: "Acme",
		baseURL: "https://api.acme.test",
		basePath: "/api/billing",
		version: "2026-11-26",
		rateLimit: { enabled: false },
	},
} as unknown as PaymentContext;

type RoutedEndpoint = {
	path: string;
	options: { method: string | string[]; metadata?: { SERVER_ONLY?: boolean } };
};

const publicRoutes = Object.values(getRouterEndpoints(testContext))
	.filter(
		(value): value is RoutedEndpoint =>
			typeof value === "function" && "path" in value && "options" in value,
	)
	.filter((endpoint) => isPublicNoStorePath(endpoint.path))
	.flatMap((endpoint) =>
		[endpoint.options.method]
			.flat()
			.map((method) => [method, endpoint.path] as const),
	);

describe("public checkout, pay and payment link answers", () => {
	const { handler } = router(testContext, { routeServerOnly: "all" });

	test("cover the checkout session, pay, portal and payment link routes", () => {
		const paths = publicRoutes.map(([, path]) => path);
		expect(paths).toContain("/checkout/sessions/public/:token");
		expect(paths).toContain("/checkout/sessions/public/:token/payment_options");
		expect(paths).toContain("/checkout/sessions/public/:token/attempt");
		expect(paths).toContain(
			"/checkout/sessions/public/:token/attempt/report_transaction",
		);
		expect(paths).toContain("/checkout/sessions/public/:token/currency");
		expect(paths).toContain("/pay/:token");
		expect(paths).toContain("/pay/:token/payment_options");
		expect(paths).toContain("/pay/:token/attempt");
		expect(paths).toContain("/pay/:token/attempt/report_transaction");
		expect(paths).toContain("/pay/:token/receipt.pdf");
		expect(paths).toContain("/pay/:token/credit_notes/:id/pdf");
		expect(paths).toContain("/payment_links/public/:token");
		expect(paths).toContain("/customer_portal/:token");
		expect(paths).toContain("/benefits/portal/:token");
		expect(paths).not.toContain("/customer_portal/sessions");
		expect(paths).not.toContain("/benefits/portal/sessions");
	});

	test.each(publicRoutes)(
		"%s %s answers with Cache-Control: no-store",
		async (method, path) => {
			const response = await handler(
				new Request(
					`${BASE}${path
						.replace(":token", "tok_doesnotexist")
						.replace(":id", "cn_doesnotexist")
						.replace(":fileId", "file_doesnotexist")}`,
					{
						method,
						headers: { "Content-Type": "application/json" },
						body: method === "GET" ? null : "{}",
					},
				),
			);

			expect(response.headers.get("Cache-Control")).toContain("no-store");
		},
	);

	test("a successful public answer is marked no-store and keeps its body", async () => {
		const response = withPublicNoStore(
			Response.json({ status: "OPEN" }),
			new Request(`${BASE}/checkout/sessions/public/tok_1`),
			"/api/billing",
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.json()).toEqual({ status: "OPEN" });
	});

	test("an existing private, no-store header is kept", () => {
		const response = withPublicNoStore(
			new Response("pdf", {
				headers: { "Cache-Control": "private, no-store" },
			}),
			new Request(`${BASE}/pay/tok_1/receipt.pdf`),
			"/api/billing",
		);

		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
	});

	test("a server route is left without Cache-Control", async () => {
		const response = await handler(
			new Request(`${BASE}/payment_links/plink_doesnotexist`),
		);

		expect(response.headers.get("Cache-Control")).toBeNull();
	});
});
