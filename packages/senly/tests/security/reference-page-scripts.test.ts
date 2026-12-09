import { afterEach, describe, expect, test, vi } from "vitest";

import { router } from "@/core/api";
import type { OpenApiDocument } from "@/core/api/openapi/generate";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type { PaymentContext } from "@/core/types/context";

// SAFETY: the /reference route reads only options, appName, baseURL, pluginNamespaces and paymentRegistry, so no database or Redis is needed.
const productionContext = {
	appName: "Acme",
	baseURL: "https://billing.acme.test/api/billing",
	tunnelURL: "",
	version: "0.0.0-test",
	plugins: [],
	pluginNamespaces: {},
	paymentRegistry: new ProviderRegistry(),
	options: {
		appName: "Acme",
		baseURL: "https://billing.acme.test",
		basePath: "/api/billing",
	},
} as unknown as PaymentContext;

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("the router's /reference page in production", () => {
	test("answers a plain-text notice with no script", async () => {
		vi.stubEnv("NODE_ENV", "production");
		const response = await router(productionContext).handler(
			new Request(`${productionContext.baseURL}/reference`),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/plain");
		const body = await response.text();
		expect(body).toBe("The API reference is served outside production.");
		expect(body).not.toContain("<script");
	});
});

describe("the router's /openapi.json document", () => {
	test("answers 404 JSON in production", async () => {
		vi.stubEnv("NODE_ENV", "production");
		const response = await router(productionContext).handler(
			new Request(`${productionContext.baseURL}/openapi.json`),
		);

		expect(response.status).toBe(404);
		expect(response.headers.get("content-type")).toContain("application/json");
	});

	test("serves the OpenAPI document as JSON outside production", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const response = await router(productionContext).handler(
			new Request(`${productionContext.baseURL}/openapi.json`),
		);

		expect(response.status).toBe(200);
		// SAFETY: /openapi.json returns the OpenApiDocument emitted by buildOpenApiDocument.
		const document = (await response.json()) as OpenApiDocument;
		expect(document.openapi).toMatch(/^3\./);
		expect(Object.keys(document.paths)).toContain("/ledger/entries");
		expect(Object.keys(document.paths)).not.toContain("/openapi.json");
	});
});
