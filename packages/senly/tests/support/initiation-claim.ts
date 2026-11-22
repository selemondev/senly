import { claimedInitiationMetadata } from "@/core/payments/initiation-attempt";
import type { PaymentIntentResponse } from "@/core/schemas";

type IntentStore = {
	findPaymentIntentById: (id: string) => Promise<unknown>;
	updatePaymentIntent: (
		id: string,
		data: Record<string, unknown>,
	) => Promise<unknown>;
};

export const withInitiationClaim = <A extends IntentStore>(adapter: A) => ({
	...adapter,
	claimPaymentInitiationAttempt: async (
		id: string,
		attempt: string | undefined,
	) => {
		// SAFETY: the fakes return intent-shaped objects with status, metadata and reference.
		const intent = (await adapter.findPaymentIntentById(
			id,
		)) as PaymentIntentResponse | null;
		if (!intent) return { claimed: false as const, paymentIntent: null };
		const metadata = claimedInitiationMetadata(intent, attempt, new Date());
		if (!metadata) return { claimed: false as const, paymentIntent: intent };
		await adapter.updatePaymentIntent(id, { provider_metadata: metadata });
		return {
			claimed: true as const,
			paymentIntent: { ...intent, provider_metadata: metadata },
		};
	},
	updatePaymentIntentUnderLock: async (
		id: string,
		change: (current: PaymentIntentResponse) => Record<string, unknown> | null,
	) => {
		// SAFETY: the fakes return intent-shaped objects with status, metadata and reference.
		const intent = (await adapter.findPaymentIntentById(
			id,
		)) as PaymentIntentResponse | null;
		const data = intent ? change(intent) : null;
		if (!data) return null;
		await adapter.updatePaymentIntent(id, data);
		return { ...intent, ...data };
	},
});
