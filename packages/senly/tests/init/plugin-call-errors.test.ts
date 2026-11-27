import { ApiError, isApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createSenlyEndpoint } from "@/core/init";
import { initSenly } from "@/core/init/base";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";

const refund = createSenlyEndpoint(
	"/shop/refund",
	{ method: "POST" },
	async () => {
		throw new ApiError(
			"This order can no longer be refunded.",
			"ORDER_NOT_REFUNDABLE",
			409,
		);
	},
);

describe("plugin calls through the instance", () => {
	beforeEach(() => {
		vi.stubEnv(
			"SENLY_WEBHOOK_SECRET",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0",
		);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("a plugin route's ApiError reaches the caller unwrapped", async () => {
		// SAFETY: the plugin route reads nothing from the context, so a stub context and options suffice.
		const options = {
			database: {},
			redis: {},
			baseURL: "http://localhost:3000",
			plugins: [{ id: "shop", endpoints: () => ({}) }],
		} as unknown as SenlyOptions;
		const context = {
			options,
			pluginApiNamespaces: { shop: { refund } },
		} as unknown as PaymentContext;
		const billing = initSenly(options, async () => context) as unknown as {
			shop: { refund: (data: unknown) => Promise<unknown> };
		};

		const error = await billing.shop
			.refund({ order_id: "ord_1" })
			.catch((thrown: unknown) => thrown);

		expect(isApiError(error)).toBe(true);
		expect(error).toMatchObject({
			errorCode: "ORDER_NOT_REFUNDABLE",
			statusCode: 409,
		});
	});
});
