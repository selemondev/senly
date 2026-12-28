import { expect, test } from "vitest";

import { configuredCallbacks } from "@/core/payments/inbound/configured";
import type { PaymentContext } from "@/core/types/context";
import { createDarajaRegistry, darajaFixtureEnv } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const postValidation = async (sourceIp: string, bytes?: number) => {
	const env = darajaFixtureEnv();
	const paymentRegistry = await createDarajaRegistry({
		...env,
		DARAJA_C2B_ENABLED: "true",
	});
	const registry = paymentRegistry.configured;
	if (!registry) throw new Error("Missing Daraja registration");
	try {
		const route = registry.callbacks.find(
			(route) => route.name === "c2bValidation",
		);
		if (!route) throw new Error("Missing validation callback");
		const context = partialFake<PaymentContext>({
			internalAdapter: {
				findPaymentInstanceState: async () => null,
				listProviderNetworkAccounts: async () => [],
			},
			paymentRegistry,
			options: {
				trustedIpHeaders: ["x-real-ip"],
				rateLimit: { enabled: false },
			},
			logger: { warn() {} },
		});
		const sample = JSON.stringify({
			TransactionType: "Pay Bill",
			TransID: "QKTRANS002",
			TransTime: "20261105120000",
			TransAmount: "50",
			BusinessShortCode: env.DARAJA_BUSINESS_SHORT_CODE,
			BillRefNumber: "INV-0002",
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254712345678",
			FirstName: "Renée",
		});
		const body =
			bytes === undefined
				? sample
				: sample + " ".repeat(bytes - Buffer.byteLength(sample));
		const response = await configuredCallbacks(registry)(
			context,
			new Request(route.url, {
				method: route.method,
				headers: {
					"x-real-ip": sourceIp,
					"content-type": "application/json",
				},
				body,
			}),
		);
		return response?.status;
	} finally {
		await registry.shutdown();
	}
};
test.each([
	["196.201.214.200", 200],
	["::ffff:196.201.214.200", 200],
	["::ffff:192.0.2.90", 403],
] as const)(
	"checks the trusted gateway IP %s on a registered Daraja callback",
	async (sourceIp, status) => {
		expect(await postValidation(sourceIp)).toBe(status);
	},
);
test.each([
	[65536, 200],
	[65537, 413],
] as const)(
	"counts UTF-8 bytes at the registered callback limit of 65536 bytes (%i)",
	async (bytes, status) => {
		expect(await postValidation("196.201.214.200", bytes)).toBe(status);
	},
);
