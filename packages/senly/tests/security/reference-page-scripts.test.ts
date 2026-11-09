import { afterEach, describe, expect, test, vi } from "vitest";

import { router } from "@/core/api";
import type { PaymentContext } from "@/core/types/context";

// SAFETY: the /reference route reads only options, appName, baseURL and pluginNamespaces, so no database or Redis is needed.
const productionContext = {
	appName: "Acme",
	baseURL: "https://billing.acme.test/api/billing",
	tunnelURL: "",
	version: "0.0.0-test",
	pluginNamespaces: {},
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
	test("loads no third-party script without a pinned integrity hash on the billing origin", async () => {
		vi.stubEnv("NODE_ENV", "production");
		const response = await router(productionContext).handler(
			new Request(`${productionContext.baseURL}/reference`),
		);
		const html = response.status === 200 ? await response.text() : "";
		const externalScripts = [
			...html.matchAll(/<script\b[^>]*\bsrc="https?:\/\/[^"]+"[^>]*>/g),
		].map((match) => match[0]);

		expect(
			externalScripts.filter(
				(tag) => !/\bintegrity="sha(256|384|512)-/.test(tag),
			),
		).toEqual([]);
	});
});
