import { isProviderId, PaymentProviders } from "@senly/shared";
import { describe, expect, test } from "vitest";

import type { PaymentProvider } from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { compileSenlySchemaAtVersion } from "@/core/schema-registry";
import { paymentIntentResponseSchema } from "@/core/schemas";
import { testProviderBase } from "@/test-support/provider-fixtures";

const PROVIDER_COLUMNS = [
	["agent_orders", "provider"],
	["agent_quotes", "provider"],
	["payment_intents", "payment_provider"],
	["payment_methods", "payment_provider"],
	["payment_receipts", "payment_provider"],
	["provider_callbacks", "provider"],
	["refunds", "payment_provider"],
	["transactions", "payment_provider"],
] as const;

const provider = (id: string): PaymentProvider => ({
	...testProviderBase(id),
	id,
	displayName: id,
	accountId: "default",
	capabilities: () => [ProviderCapability.INITIATE_PUSH],
	supports: (capability) => capability === ProviderCapability.INITIATE_PUSH,
	initiate: async () => {},
});
describe("provider IDs", () => {
	test("accepts uppercase IDs that a plugin can choose", () => {
		expect(isProviderId("AIRTEL_MONEY")).toBe(true);
		expect(isProviderId("KOPOKOPO")).toBe(true);
		expect(isProviderId(PaymentProviders.DARAJA)).toBe(true);
	});

	test("refuses IDs that are empty, lowercase, too long or contain symbols", () => {
		for (const id of [
			"",
			"airtel",
			"A",
			"AIRTEL-MONEY",
			"X".repeat(33),
			"1ABC",
		]) {
			expect(isProviderId(id)).toBe(false);
		}
	});

	test("the registry refuses a provider with an invalid ID", () => {
		expect(() =>
			new ProviderRegistry().register(provider("not valid")),
		).toThrow(/provider ID/i);
	});

	test("the registry accepts a provider that core does not list", () => {
		const registry = new ProviderRegistry().register(provider("AIRTEL_MONEY"));
		expect(registry.has("AIRTEL_MONEY")).toBe(true);
	});
});

describe("provider columns", () => {
	const compiled = compileSenlySchemaAtVersion("2026-08-27");

	test.each(PROVIDER_COLUMNS)(
		"%s.%s stores any registered provider ID",
		(tableName, columnName) => {
			const table = compiled.tables.find((item) => item.name === tableName);
			const column = Object.values(table?.columns ?? {}).find(
				(item) => item.name === columnName,
			);
			expect(column, `${tableName}.${columnName}`).toBeDefined();
			expect(column?.type).toBe("string");
			expect(column?.length).toBe(32);
		},
	);

	test("the payment intent response schema accepts a plugin provider ID", () => {
		const providerField = paymentIntentResponseSchema.shape.provider;
		expect(providerField.safeParse("AIRTEL_MONEY").success).toBe(true);
		expect(providerField.safeParse("airtel money").success).toBe(false);
	});
});
