import { describe, expect, test } from "vitest";

import { getRouterEndpoints } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type {
	SenlyPlugin,
	SenlyPluginContext,
	SenlyPluginEndpointTree,
} from "@/core/plugins";
import {
	betterAuth,
	cloudflare,
	discord,
	github,
	slack,
} from "@/core/plugins/builtin";
import { pluginIdToNamespace } from "@/core/plugins/collect";
import type { PaymentContext } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

const PUBLIC_ROUTES = [
	"DELETE /test_clocks/:id",
	"GET /benefits/portal/:token",
	"GET /benefits/portal/:token/files/:fileId",
	"GET /better-auth/customer",
	"GET /better-auth/session",
	"GET /checkout/sessions/public/:token",
	"GET /checkout/sessions/public/:token/attempt",
	"GET /checkout/sessions/public/:token/payment_options",
	"GET /customer_portal/:token",
	"GET /customer_portal/:token/invoices",
	"GET /customer_portal/:token/invoices/:id/pdf",
	"GET /customer_portal/:token/payment_methods",
	"GET /customer_portal/:token/subscriptions",
	"GET /customer_portal/:token/usage",
	"GET /discord/connect",
	"GET /discord/oauth/callback",
	"GET /github/connect",
	"GET /github/oauth/callback",
	"GET /pay/:token",
	"GET /pay/:token/attempt",
	"GET /pay/:token/credit_notes/:id/pdf",
	"GET /pay/:token/payment_options",
	"GET /pay/:token/receipt.pdf",
	"GET /payment_links/public/:token",
	"GET /test_clocks",
	"GET /test_clocks/:id",
	"GET /tunnel/events",
	"GET /tunnel/status",
	"POST /better-auth/customer/resolve",
	"POST /better-auth/webhooks/subject-deleted",
	"POST /better-auth/webhooks/subject-updated",
	"POST /checkout/sessions/public/:token/attempt/report_transaction",
	"POST /checkout/sessions/public/:token/currency",
	"POST /checkout/sessions/public/:token/discount",
	"POST /checkout/sessions/public/:token/pay",
	"POST /customer_portal/:token/invoices/:id/pay",
	"POST /customer_portal/:token/payment_methods",
	"POST /customer_portal/:token/payment_methods/:id/default",
	"POST /customer_portal/:token/subscriptions/:id/cancel",
	"POST /customer_portal/:token/subscriptions/:id/resume",
	"POST /license_keys/validate",
	"POST /pay/:token",
	"POST /pay/:token/attempt/report_transaction",
	"POST /payment_intents/callback",
	"POST /payment_links/public/:token/sessions",
	"POST /providers/daraja/c2b/confirmation",
	"POST /providers/daraja/c2b/validation",
	"POST /test_clocks",
	"POST /test_clocks/:id/advance",
	"POST /test_clocks/:id/outcomes",
	"POST /test_clocks/:id/transfers",
];

const passthrough = createPaymentMiddleware(async () => ({}));

const pluginContext = partialFake<SenlyPluginContext>({
	rateLimit: () => passthrough,
});

const plugins: SenlyPlugin[] = [
	betterAuth({ auth: { api: { getSession: async () => null } } }),
	github({ clientId: "c", clientSecret: "s", token: "t" }),
	discord({ clientId: "c", clientSecret: "s", botToken: "b" }),
	slack({ botToken: "xoxb" }),
	cloudflare(),
];

const context = partialFake<PaymentContext>({
	options: { appName: "Acme", version: "2026-11-26" },
	pluginNamespaces: Object.fromEntries(
		plugins.map((plugin): [string, SenlyPluginEndpointTree] => [
			pluginIdToNamespace(plugin.id),
			// SAFETY: bundled plugin endpoints are StrictEndpoint trees matching SenlyPluginEndpointTree.
			(plugin.endpoints?.(pluginContext) ?? {}) as SenlyPluginEndpointTree,
		]),
	),
});

type RoutedEndpoint = {
	path: string;
	options: { method: string | string[]; metadata?: { SERVER_ONLY?: boolean } };
};

describe("routes billing.handler serves", () => {
	test("are exactly the public allowlist; every other route is server-only", () => {
		const served = Object.values(getRouterEndpoints(context))
			.filter(
				(value): value is RoutedEndpoint =>
					value instanceof Function && "path" in value && "options" in value,
			)
			.filter((endpoint) => endpoint.options.metadata?.SERVER_ONLY !== true)
			.flatMap((endpoint) =>
				[endpoint.options.method]
					.flat()
					.map((method) => `${method} ${endpoint.path}`),
			)
			.sort();

		expect(served).toEqual(PUBLIC_ROUTES);
	});
});
