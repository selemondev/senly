import { randomUUID } from "node:crypto";

import {
	createProviderRegistry,
	definePaymentProvider,
	type RefundInput,
} from "@senly/provider";
import { createProviderSandbox } from "@senly/provider/testing";
import { Currency, RefundStatus } from "@senly/shared";

import { createPaymentRegistry } from "@/core/payments/provider-registry";
import { inspectConfigured } from "@/core/providers/configured";
import {
	handleRefundSend,
	handleRefundCheck,
} from "@/core/queue/workers/neutral-refunds";
import { sealSecret } from "@/core/security/secret-box";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { installCatalog } from "@/test-support/provider-scope";

export const refundNetwork = { provider: "shop", name: "Store card" };
export async function refundFixture() {
	const account = "store-account";
	const baseURL = "https://merchant.example/api/billing";
	const secret = randomUUID();
	const sandbox = createProviderSandbox({
		account,
		nextAction: { type: "redirect", url: "https://shop.example/pay" },
	});
	const issued = new Map<string, RefundInput>();
	const provider = definePaymentProvider({
		id: "store",
		version: 1,
		name: refundNetwork.name,
		methods: {
			card: {
				name: refundNetwork.name,
				type: "card",
				currencies: ["KES"],
				flow: "HOSTED",
			},
		},
		create() {
			return {
				account,
				collect: sandbox.collect,
				preparePayer: ({ payer }) => ({ type: "ready", payer }),
				refund: {
					async send(input) {
						issued.set(input.reference, input);
						return {
							type: "started",
							providerReference: "return-" + input.reference,
						};
					},
					async query({ reference }) {
						const request = issued.get(reference);
						if (!request) return { status: "pending" };
						return {
							status: "succeeded",
							reference,
							account,
							providerReference: "return-" + reference,
							transactionId: "reversal-" + reference,
							money: request.money,
							originalTransactionId: request.originalTransactionId,
							occurredAt: new Date(),
						};
					},
				},
			};
		},
	});
	const { input, report } = inspectConfigured({
		providers: { shop: provider() },
		mode: "test",
		baseURL,
	});
	const registry = await createProviderRegistry({
		providers: input.providers,
		mode: "test",
		baseURL,
	});
	const { payments } = registry;
	const paymentRegistry = createPaymentRegistry(
		{ registry, report },
		input.providers,
	);
	const restore = installCatalog(input);
	const dependencies = (context: PaymentContext) =>
		({
			context,
			adapter: context.adapter,
			internalAdapter: context.internalAdapter,
			apiVersion: DEFAULT_VERSION,
		}) as const;
	async function charge(id: string, amount: number) {
		const choice = {
			sessionId: id,
			money: { currency: Currency.KES, amount },
			reference: id,
			idempotencyKey: id,
			payer: { email: "buyer@example.test" },
		};
		const option = payments.options(choice)[0];
		if (!option) throw new Error("Missing card option");
		const plan = await payments.prepare({ ...choice, optionId: option.id });
		if (plan.type !== "ready") throw new Error("Could not prepare charge");
		const signal = AbortSignal.timeout(3000);
		const started = await payments.collect(plan.attempt, signal);
		if (started.type !== "started") throw new Error("Could not send charge");
		sandbox.confirm(id, "payment-" + id, new Date());
		const proof = await payments.query(
			{ ...plan.attempt, providerReference: started.providerReference },
			signal,
		);
		if (proof.status !== "succeeded") throw new Error("Missing receipt");
		return { payment: plan.attempt, receipt: proof };
	}
	async function prepare(
		context: PaymentContext,
		data: { payment_intent_id: string; customer_id: string; amount: number },
	) {
		const store = context.internalAdapter;
		const intent = await store.findPaymentIntentById(data.payment_intent_id);
		if (!intent || intent.currency !== Currency.KES)
			throw new Error("Expected a KES purchase");
		const reference = randomUUID();
		const original = await charge(intent.id, intent.amount);
		const plan = await payments.refund.prepare({
			...original,
			reference,
			idempotencyKey: reference,
			money: { currency: intent.currency, amount: data.amount },
		});
		if (plan.type !== "ready") throw new Error("Could not prepare refund");
		const { originalTransactionId, binding } = plan.attempt;
		const state = {
			originalTransactionId,
			binding,
			intentId: intent.id,
			customerId: data.customer_id,
			network: "card",
		};
		const refund = await store.createRefund({
			...data,
			provider: refundNetwork.provider,
			currency: intent.currency,
			reference,
			configured_refund: sealSecret(
				JSON.stringify(state),
				secret,
				"field-encryption",
			),
		});
		const active = await store.updateRefundStatusIfCurrent(
			refund.id,
			[RefundStatus.PENDING],
			{ status: RefundStatus.PROCESSING },
		);
		if (!active) throw new Error("Missing processing refund");
		return active;
	}
	return {
		secret,
		paymentRegistry,
		async close() {
			restore();
			paymentRegistry.shutdown();
			await registry.shutdown();
		},
		prepare,
		async send(context: PaymentContext, data: Parameters<typeof prepare>[1]) {
			const refund = await prepare(context, data);
			const result = await handleRefundSend(
				{ refund_id: refund.id },
				dependencies(context),
			);
			if (result.status !== "started")
				throw new Error("Refund failed to start: " + result.status);
			return refund;
		},
		check(context: PaymentContext, id: string) {
			return handleRefundCheck(
				{ refund_id: id, attempt: 0 },
				dependencies(context),
			);
		},
	};
}
