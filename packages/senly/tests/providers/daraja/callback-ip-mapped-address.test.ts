import { describe, expect, test } from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createDarajaRegistry } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const STK_FAILURE = {
	Body: {
		stkCallback: {
			MerchantRequestID: "mr_MAPPED01",
			CheckoutRequestID: "ws_CO_MAPPED01",
			ResultCode: 1032,
			ResultDesc: "Request cancelled by user",
		},
	},
};

const deliver = async (sourceIp: string) => {
	const internalAdapter = partialFake<InternalAdapter>(
		new Proxy(
			{},
			{
				get: (_target, method) => async () =>
					method === "findPaymentIntentsAwaitingStkResult" ? [] : null,
			},
		),
	);
	const context = partialFake<PaymentContext>({
		options: {
			version: DEFAULT_VERSION,
			trustedIpHeaders: ["x-real-ip"],
			redis: {
				get: async () => null,
				set: async () => {},
				consume: async () => ({
					admitted: true,
					count: 0,
					remaining: 1,
					reset: Date.now(),
				}),
			},
		},
		version: DEFAULT_VERSION,
		runtimeEvents: { emit: <T>(value: T) => value },
		logger: { info() {}, warn() {}, error() {} },
		internalAdapter,
		adapter: {},
		internalQueues: { payment: { add: async () => ({ id: "job" }) } },
		paymentRegistry: createDarajaRegistry(),
	});
	try {
		await receiveDarajaCallback()({
			context,
			request: new Request(
				"https://merchant.example.com/payment_intents/callback",
				{
					method: "POST",
					headers: { "x-real-ip": sourceIp },
					body: JSON.stringify(STK_FAILURE),
				},
			),
		});
		return "accepted";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
};

describe("Daraja callback source IP written in IPv4-mapped IPv6 form", () => {
	test("accepts a Safaricom gateway IP that a dual-stack proxy reports as ::ffff:196.201.214.200", async () => {
		expect(await deliver("196.201.214.200")).toBe("accepted");
		expect(await deliver("::ffff:196.201.214.200")).toBe("accepted");
	});
});
