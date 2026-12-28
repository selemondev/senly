import { describe, expect, test } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
const connect = () =>
	testDarajaProvider({
		...darajaFixtureEnv(),
		DARAJA_BUSINESS_SHORT_CODE: "600000",
		DARAJA_C2B_ENABLED: "true",
	}).connect({
		mode: "test",
		key: "mobile",
		baseURL: "https://merchant.example/api/billing",
	});
const request = (amount: string, reference = "INV-000101") => ({
	query: new URLSearchParams(),
	headers: new Headers(),
	receivedAt: new Date(),
	sourceIp: "196.201.214.200",
	body: new TextEncoder().encode(
		JSON.stringify({
			TransactionType: "Pay Bill",
			TransID: "QKVALID001",
			TransTime: "20261105120000",
			TransAmount: amount,
			BusinessShortCode: "600000",
			BillRefNumber: reference,
			InvoiceNumber: "",
			OrgAccountBalance: "",
			ThirdPartyTransID: "",
			MSISDN: "254700000001",
			FirstName: "Wanjiru",
			MiddleName: "",
			LastName: "",
		}),
	),
});
const signal = new AbortController().signal;
describe("Daraja C2B validation amounts", () => {
	test.each([
		["101", "INV-000101"],
		["250000.00", "ACC-7KQ4M2XD"],
		["500", "acc-7kq4m2xd"],
	])(
		"accepts a whole-shilling payment of %s KES to %s",
		async (amount, reference) => {
			const provider = await connect();
			const result = await provider.callbacks
				.find((c) => c.name === "c2bValidation")!
				.dispatch(request(amount, reference), signal);
			if (result.kind !== "validation")
				throw new Error("Expected a validation response");
			expect(await result.response.json()).toEqual({
				ResultCode: "0",
				ResultDesc: "Accepted",
			});
		},
	);
	test.each([
		["100.50", 10050n],
		["250001", 25000100n],
	] as const)(
		"declines validation of %s KES without discarding a payment that already arrived",
		async (amount, baseUnits) => {
			const provider = await connect();
			const validation = await provider.callbacks
				.find((c) => c.name === "c2bValidation")!
				.dispatch(request(amount), signal);
			if (validation.kind !== "validation")
				throw new Error("Expected a validation response");
			expect(await validation.response.json()).toEqual({
				ResultCode: "C2B00013",
				ResultDesc: "Rejected",
			});
			expect(
				await provider.callbacks
					.find((c) => c.name === "c2bConfirmation")!
					.dispatch(request(amount), signal),
			).toMatchObject({
				kind: "event",
				facts: [
					{
						kind: "transfer",
						trust: "seen",
						reference: "INV-000101",
						value: { baseUnits, currency: "KES", decimals: 2 },
					},
				],
			});
		},
	);
});
