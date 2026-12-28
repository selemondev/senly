import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { describe, expect, test } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";

const connect = (value: Record<string, string>) =>
	testDarajaProvider({ ...darajaFixtureEnv(), ...value }).connect({
		mode: "test",
		baseURL: "https://merchant.example",
	});

describe("Daraja paybill callbacks follow the STK target", () => {
	test("a paybill accepts references only when C2B is enabled", async () => {
		const provider = await connect({ DARAJA_C2B_ENABLED: "true" });
		expect(provider.callbacks.map((route) => route.name)).toEqual(
			expect.arrayContaining(["c2bValidation", "c2bConfirmation"]),
		);
		const off = await connect({});
		expect(off.callbacks.some((route) => route.name.startsWith("c2b"))).toBe(
			false,
		);
	});
	test("a Buy Goods till cannot accept paybill references", async () => {
		const till = {
			DARAJA_TRANSACTION_TYPE: "till",
			DARAJA_TILL_NUMBER: "123456",
		};
		const provider = await connect(till);
		expect(
			provider.callbacks.some((route) => route.name.startsWith("c2b")),
		).toBe(false);
		await expect(
			connect({ ...till, DARAJA_C2B_ENABLED: "true" }),
		).rejects.toThrow(/paybill/);
	});
});

test.each(["buyer", "operator"] as const)(
	"reports an unconfigured Daraja registration safely to the %s",
	async (audience) => {
		const registry = createInactivePaymentRegistry();
		expect(
			await inactiveRefusal(async () =>
				registry.assertActive("daraja", audience),
			),
		).toEqual({ code: "PAYMENT_METHOD_INACTIVE", status: 400, audience });
	},
);

test("the published catalog identifies the same provider as the connected Daraja registration", async () => {
	const provider = await connect({});
	expect(
		PROVIDER_CATALOG.find((entry) => entry.key === "daraja")?.adapterId,
	).toBe(provider.id);
});
