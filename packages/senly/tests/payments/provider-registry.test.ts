import { PaymentProviders } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import type { PaymentProvider } from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { createDarajaProvider } from "@/core/payments/providers/daraja-provider";
import { paymentRegistry } from "@/core/payments/registry";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";

const fakeProvider = (
	id: string,
	capabilities: ProviderCapability[],
): PaymentProvider => {
	const set = new Set(capabilities);
	return {
		id: id as PaymentProvider["id"],
		capabilities: () => capabilities,
		supports: (capability) => set.has(capability),
		initiate: async () => {},
	};
};

/** Captures the jobs enqueued onto the payment queue without touching Redis. */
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
				ProviderCapability.REVERSE,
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

describe("paymentRegistry (default wiring)", () => {
	test("has Daraja registered with its advertised capabilities", () => {
		expect(paymentRegistry.has(PaymentProviders.DARAJA)).toBe(true);
		const caps = paymentRegistry.capabilities(PaymentProviders.DARAJA);
		expect(caps).toContain(ProviderCapability.INITIATE_PUSH);
		expect(caps).toContain(ProviderCapability.COLLECT_C2B);
		expect(caps).toContain(ProviderCapability.QUERY_STATUS);
		expect(caps).toContain(ProviderCapability.REGISTER_CALLBACKS);
		expect(caps).toContain(ProviderCapability.REVERSE);
		expect(caps).not.toContain(ProviderCapability.PULL_TRANSACTIONS);
	});
});

describe("DarajaProvider.initiate", () => {
	test("enqueues a payment-initiation job with the intent's fields", async () => {
		const daraja = createDarajaProvider();
		const { queues, added } = captureQueues();

		await daraja.initiate({ queues }, intent());

		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe(`payment:initiate:${PaymentProviders.DARAJA}`);
		const data = (added[0]!.data as { data: Record<string, unknown> }).data;
		expect(data.payment_intent_id).toBe("pi_1");
		expect(data.provider).toBe(PaymentProviders.DARAJA);
		expect(data.phone_number).toBe("+254700000000");
		expect(data.amount).toBe(1000);
	});

	test("account_reference prefers invoice, then subscription, then intent id", async () => {
		const daraja = createDarajaProvider();

		const ref = async (i: PaymentIntentResponse) => {
			const { queues, added } = captureQueues();
			await daraja.initiate({ queues }, i);
			return (added[0]!.data as { data: { account_reference: string } }).data
				.account_reference;
		};

		expect(
			await ref(intent({ invoice_id: "in_1", subscription_id: "sub_1" })),
		).toBe("in_1");
		expect(
			await ref(intent({ invoice_id: null, subscription_id: "sub_1" })),
		).toBe("sub_1");
		expect(await ref(intent({ invoice_id: null, subscription_id: null }))).toBe(
			"pi_1",
		);
	});
});

describe("initiateProviderPayment", () => {
	test("routes a Daraja intent through the registry and enqueues it", async () => {
		const { queues, added } = captureQueues();
		await initiateProviderPayment(queues, intent());
		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe(`payment:initiate:${PaymentProviders.DARAJA}`);
	});

	test("throws for an unregistered provider", async () => {
		const { queues } = captureQueues();
		await expect(
			initiateProviderPayment(
				queues,
				intent({ provider: "STRIPE" as PaymentIntentResponse["provider"] }),
			),
		).rejects.toThrow(/not supported/);
	});
});
