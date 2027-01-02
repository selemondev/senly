import { ApiError } from "@senly/errors";
import type { PreparedCharge } from "@senly/provider";
import {
	currencyExponent,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import type { PaymentContext } from "@/core/types/context";

import { prepareChargeDispatch, sealCharge } from "./configured-charge";

export async function recordConfiguredPayment(
	ctx: PaymentContext,
	charge: PreparedCharge,
	label: string,
	network: string,
	origin:
		| { sessionId: string; requestHash: string }
		| {
				sessionId: null;
				invoiceId: string;
				subscriptionId?: string;
				requestHash: string;
		  },
	customerId: string,
	requestId: string,
) {
	const { adapter, internalAdapter: store } = ctx;
	const { money, idempotencyKey } = charge;
	const { currency } = money;
	const { registration: provider, account, flow } = charge.binding;
	if (
		!flow ||
		flow === "PAYER_TRANSFER" ||
		ctx.paymentRegistry.networkAccount(provider, network) !== account
	)
		throw new ApiError(
			"The payment method is unavailable.",
			"PAYMENT_METHOD_INACTIVE",
			409,
		);
	const { result: intent } = await atomicStateChange(adapter, store, {
		execute: () =>
			store.createPaymentIntent({
				...money,
				customer_id: customerId,
				provider,
				idempotency_key: idempotencyKey,
				...(origin.sessionId === null
					? {
							invoice_id: origin.invoiceId,
							subscription_id: origin.subscriptionId,
						}
					: { metadata: { checkout_session_id: origin.sessionId } }),
			}),
		event: (intent) => ({
			type: EventsEnum.PAYMENT_INTENT_CREATED,
			data: { payment_intent: intent },
			object_type: "payment_intent",
			object_id: intent.id,
			api_version: ctx.version,
			request_id: requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PAYMENT_INTENT_CREATED,
				intent.id,
			),
		}),
	});
	const sent = realClock.now();
	const attempt = await store.createPaymentAttempt({
		payment_intent_id: intent.id,
		provider,
		network,
		account,
		flow,
		...money,
		reference: charge.reference,
		asset_id: currency,
		asset_symbol: currency,
		asset_unit: currency,
		asset_amount: BigInt(money.amount),
		asset_decimals: currencyExponent(currency),
		raw: sealCharge(ctx, {
			label,
			charge,
			...(origin.sessionId === null ? { ...origin, network } : origin),
			intentId: intent.id,
		}),
		sent_at: sent,
		next_check_at: new Date(sent.getTime() + 60000),
	});
	await atomicStateChange(adapter, store, {
		execute: async () => {
			const confirmed = await store.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			if (!confirmed)
				throw new ApiError(
					"The payment is already in progress.",
					"PAYMENT_INTENT_ALREADY_PROCESSING",
					409,
				);
			return confirmed;
		},
		event: (confirmed) => ({
			type: EventsEnum.PAYMENT_INTENT_UPDATED,
			data: {
				payment_intent: confirmed,
				previous_attributes: { status: intent.status },
			},
			object_type: "payment_intent",
			object_id: intent.id,
			api_version: ctx.version,
			request_id: requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PAYMENT_INTENT_UPDATED,
				attempt.id,
			),
		}),
	});

	return { intent, dispatch: await prepareChargeDispatch(ctx, attempt) };
}
