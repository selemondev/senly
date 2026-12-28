import type { Currency } from "@senly/shared";

import { toUnix } from "@/core/db/utils";
import { maskPayer } from "@/core/payments/payer-identifier";
import { MASK } from "@/core/payments/progress-events";
import { isRemovedX402Payer } from "@/core/payments/x402/payment-keys";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type { X402PaymentResponse } from "@/core/schemas/versions/2026-12-27/api/x402-payment.schema";
import type { X402PaymentRecord } from "@/core/types/context";

export interface X402PaymentCharge {
	amount: number;
	currency: Currency;
}

export const x402PayerDisplay = (payer: string): string =>
	isRemovedX402Payer(payer)
		? MASK
		: maskPayer({ type: "address", value: payer });

export const x402PaymentResponse = (
	payment: X402PaymentRecord,
	charge: X402PaymentCharge,
): X402PaymentResponse => ({
	id: payment.id,
	object: "x402_payment",
	payment_intent_id: payment.payment_intent_id,
	payment_attempt_id: payment.attempt_id,
	customer_id: payment.customer_id,
	status: payment.status,
	network: payment.network,
	asset_id: payment.asset_id,
	payer: { type: "address", display: x402PayerDisplay(payment.payer) },
	amount: charge.amount,
	currency: parsePublishedCurrency(charge.currency),
	agent_identity_id: payment.agent_identity_id,
	resource_url: payment.resource_url,
	method: payment.method,
	facilitator_transaction: payment.facilitator_transaction,
	delivered_at: toUnix(payment.delivered_at),
	kept_at: toUnix(payment.kept_at),
	created_at: Math.floor(payment.created_at.getTime() / 1000),
	updated_at: Math.floor(payment.updated_at.getTime() / 1000),
});
