import { describe, expect, test } from "vitest";

import { receiveDarajaCallback } from "@/core/api/routes/payment-intents/index";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createDarajaRegistry } from "@/test-support/daraja";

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

const deliver = (sourceIp: string) => {
	const internalAdapter = new Proxy(
		{},
		{
			get: (_target, method) => async () =>
				method === "findPaymentIntentsAwaitingStkResult" ? [] : null,
		},
	);
	const context = {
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
		logger: { debug() {}, info() {}, warn() {}, error() {} },
		internalAdapter,
		adapter: {},
		internalQueues: { payment: { add: async () => ({ id: "job" }) } },
		paymentRegistry: createDarajaRegistry(),
	};
	// SAFETY: the endpoint is called directly with the input shape its handler reads.
	const endpoint = receiveDarajaCallback() as unknown as (
		input: unknown,
	) => Promise<unknown>;
	return endpoint({
		context,
		request: new Request(
			"https://merchant.example.com/payment_intents/callback",
			{
				method: "POST",
				headers: { "x-real-ip": sourceIp },
				body: JSON.stringify(STK_FAILURE),
			},
		),
	}).then(
		() => "accepted",
		(error: unknown) =>
			error instanceof Error ? error.message : String(error),
	);
};

describe("Daraja callback source IP written in IPv4-mapped IPv6 form", () => {
	test("accepts a Safaricom gateway IP that a dual-stack proxy reports as ::ffff:196.201.214.200", async () => {
		expect(await deliver("196.201.214.200")).toBe("accepted");
		expect(await deliver("::ffff:196.201.214.200")).toBe("accepted");
	});
});
