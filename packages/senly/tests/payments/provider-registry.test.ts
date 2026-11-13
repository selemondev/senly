import { PaymentProviders } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import type { PaymentProvider } from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { createDarajaProvider } from "@/core/payments/providers/daraja-provider";
import { createDarajaClient } from "@/core/providers/daraja/client";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";
import { testProviderBase } from "@/test-support/provider-fixtures";

const fakeProvider = (
	id: string,
	capabilities: ProviderCapability[],
): PaymentProvider => {
	const set = new Set(capabilities);
	return {
		...testProviderBase(id),
		id: id as PaymentProvider["id"],
		displayName: id,
		accountId: "test",
		capabilities: () => capabilities,
		supports: (capability) => set.has(capability),
		initiate: async () => {},
	};
};

const captureQueues = () => {
	const added: Array<{ name: string; data: unknown }> = [];
	const queues = {
		payment: {
			add: async (name: string, data: unknown) => {
				added.push({ name, data });
				return { id: "job_1" };
			},
		},
	} as unknown as InternalQueues;
	return { queues, added };
};

const intent = (
	overrides: Partial<PaymentIntentResponse> = {},
): PaymentIntentResponse =>
	({
		id: "pi_1",
		provider: PaymentProviders.DARAJA,
		phone_number: "+254700000000",
		amount: 1000,
		currency: "KES",
		description: "Test payment",
		invoice_id: null,
		subscription_id: null,
		...overrides,
	}) as PaymentIntentResponse;

describe("ProviderRegistry", () => {
	test("registers and resolves a provider", () => {
		const daraja = fakeProvider(PaymentProviders.DARAJA, [
			ProviderCapability.INITIATE_PUSH,
		]);
		const registry = new ProviderRegistry().register(daraja);

		expect(registry.has(PaymentProviders.DARAJA)).toBe(true);
		expect(registry.resolve(PaymentProviders.DARAJA)).toBe(daraja);
		expect(registry.list()).toEqual([daraja]);
	});

	test("resolve throws PAYMENT_PROVIDER_NOT_SUPPORTED for an unknown provider", () => {
		const registry = new ProviderRegistry();
		expect(() => registry.resolve("STRIPE" as PaymentProvider["id"])).toThrow(
			/not supported/,
		);

		try {
			registry.resolve("STRIPE" as PaymentProvider["id"]);
		} catch (error) {
			expect((error as { errorCode?: string }).errorCode).toBe(
				"PAYMENT_PROVIDER_NOT_SUPPORTED",
			);
		}
	});

	test("assertSupports gates on capability", () => {
		const daraja = fakeProvider(PaymentProviders.DARAJA, [
			ProviderCapability.INITIATE_PUSH,
		]);
		const registry = new ProviderRegistry().register(daraja);

		expect(
			registry.assertSupports(
				PaymentProviders.DARAJA,
				ProviderCapability.INITIATE_PUSH,
			),
		).toBe(daraja);

		try {
			registry.assertSupports(
				PaymentProviders.DARAJA,
				ProviderCapability.REFUND,
			);
			throw new Error("expected assertSupports to throw");
		} catch (error) {
			expect((error as { errorCode?: string }).errorCode).toBe(
				"PAYMENT_CAPABILITY_UNSUPPORTED",
			);
		}
	});

	test("register replaces an existing provider id", () => {
		const first = fakeProvider(PaymentProviders.DARAJA, []);
		const second = fakeProvider(PaymentProviders.DARAJA, [
			ProviderCapability.QUERY_STATUS,
		]);
		const registry = new ProviderRegistry().register(first).register(second);

		expect(registry.resolve(PaymentProviders.DARAJA)).toBe(second);
		expect(registry.list()).toHaveLength(1);
	});
});

describe("ProviderRegistry.register guards", () => {
	test("refuses a clearing account that belongs to another provider", () => {
		const registry = new ProviderRegistry().register(
			fakeProvider(PaymentProviders.DARAJA, []),
		);
		const taken = {
			...fakeProvider("AIRTEL_MONEY", []),
			clearingAccount: `${PaymentProviders.DARAJA}_CLEARING`,
		};

		expect(() => registry.register(taken)).toThrow(
			/already belongs to provider DARAJA/,
		);
		expect(registry.has("AIRTEL_MONEY")).toBe(false);
	});

	test("lets a provider register again with its own clearing account", () => {
		const registry = new ProviderRegistry()
			.register(fakeProvider("AIRTEL_MONEY", []))
			.register(fakeProvider("AIRTEL_MONEY", []));

		expect(registry.list()).toHaveLength(1);
	});

	test.each([
		["empty", ""],
		["blank", "   "],
		["longer than 64 characters", "a".repeat(65)],
	])("refuses an account ID that is %s", (_label, accountId) => {
		expect(() =>
			new ProviderRegistry().register({
				...fakeProvider("AIRTEL_MONEY", []),
				accountId,
			}),
		).toThrow(/account ID/i);
	});

	test("accepts an account ID of exactly 64 characters", () => {
		const registry = new ProviderRegistry().register({
			...fakeProvider("AIRTEL_MONEY", []),
			accountId: "a".repeat(64),
		});

		expect(registry.has("AIRTEL_MONEY")).toBe(true);
	});
});

describe("DarajaProvider.initiate", () => {
	test("enqueues a payment-initiation job with the intent's fields", async () => {
		const daraja = createDarajaProvider(createDarajaClient());
		const { queues, added } = captureQueues();

		await daraja.initiate({ queues }, intent());

		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe(`payment:initiate:${PaymentProviders.DARAJA}`);
		const data = (added[0]!.data as { data: Record<string, unknown> }).data;
		expect(data.payment_intent_id).toBe("pi_1");
		expect(data.provider).toBe(PaymentProviders.DARAJA);
		expect(data).not.toHaveProperty("phone_number");
		expect(data.amount).toBe(1000);
	});
});

describe("initiateProviderPayment", () => {
	const registry = new ProviderRegistry().register(
		createDarajaProvider(createDarajaClient()),
	);

	test("routes a Daraja intent through the registry and enqueues it", async () => {
		const { queues, added } = captureQueues();
		await initiateProviderPayment(registry, queues, intent());
		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe(`payment:initiate:${PaymentProviders.DARAJA}`);
	});

	test("throws for an unregistered provider", async () => {
		const { queues } = captureQueues();
		await expect(
			initiateProviderPayment(
				registry,
				queues,
				intent({ provider: "STRIPE" as PaymentIntentResponse["provider"] }),
			),
		).rejects.toThrow(/not supported/);
	});
});
