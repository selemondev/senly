import { ApiError, isApiError } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createSenlyEndpoint } from "@/core/init";
import { initSenly } from "@/core/init/base";
import type { SenlyWrappedEndpoint } from "@/core/plugins/types";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { partialFake } from "@/test-support/partial-fake";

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
			"SENLY_SECRET",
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
		const options = {
			version: "2026-11-26",
			database: partialFake<SenlyOptions["database"]>({}),
			redis: partialFake<SenlyOptions["redis"]>({}),
			baseURL: "http://localhost:3000",
			plugins: [{ id: "shop", endpoints: () => ({}) }],
		} satisfies SenlyOptions;
		const wrappedRefund: SenlyWrappedEndpoint = Object.assign(
			async () => refund(),
			{ path: refund.path, options: refund.options },
		);
		const context = partialFake<PaymentContext<typeof options>>({
			options,
			pluginApiNamespaces: { shop: { refund: wrappedRefund } },
		});
		type BillingWithShop = Payment<typeof options> & {
			shop: { refund: (data: { order_id: string }) => Promise<void> };
		};
		// SAFETY: initSenly attaches a runtime namespace proxy for each configured plugin id.
		const billing = initSenly(options, async () => context) as BillingWithShop;

		let error: unknown;
		try {
			await billing.shop.refund({ order_id: "ord_1" });
		} catch (thrown) {
			error = thrown;
		}

		expect(isApiError(error)).toBe(true);
		expect(error).toMatchObject({
			errorCode: "ORDER_NOT_REFUNDABLE",
			statusCode: 409,
		});
	});
});
