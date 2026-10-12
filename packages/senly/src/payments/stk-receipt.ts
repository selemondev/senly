import { PaymentProviders } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { nowUnix } from "@/core/context/clock";
import { normalizePhoneNumber } from "@/core/providers/daraja/utils";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

import { quantizeToShillingMinorUnits } from "./money-scale";

const RECEIPT_WINDOW_BEFORE_SECONDS = 60;
const RECEIPT_WINDOW_AFTER_SECONDS = 10 * 60;

const stkProviderMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().min(1).optional().catch(undefined),
		checkout_request_id: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

/** Daraja keeps only the first 12 characters of an STK AccountReference, which is what Pull reports back as the bill reference. */
export const stkAccountReference = (
	intent: Pick<PaymentIntentResponse, "id" | "invoice_id" | "subscription_id">,
) => (intent.invoice_id ?? intent.subscription_id ?? intent.id).slice(0, 12);

export const stkReceiptNumber = (
	intent: Pick<PaymentIntentResponse, "provider_metadata">,
) =>
	stkProviderMetadataSchema.parse(intent.provider_metadata)
		.provider_receipt_number ?? null;

type ReversibleIntent = Pick<
	PaymentIntentResponse,
	| "id"
	| "amount"
	| "phone_number"
	| "invoice_id"
	| "subscription_id"
	| "provider_transaction_id"
	| "provider_metadata"
	| "created_at"
	| "completed_at"
>;

const claimPulledReceipt = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	intent: ReversibleIntent,
) => {
	const siblingReceipts = new Set(
		intent.invoice_id
			? (await internalAdapter.findPaymentIntentsByInvoice(intent.invoice_id))
					.map(stkReceiptNumber)
					.filter((receipt) => receipt !== null)
			: [],
	);
	const phone = normalizePhoneNumber(intent.phone_number);
	const candidates = (
		await internalAdapter.findUnclaimedPaymentReceipts({
			provider: PaymentProviders.DARAJA,
			payment_reference: stkAccountReference(intent),
			amount: quantizeToShillingMinorUnits(intent.amount),
			recorded_from: intent.created_at - RECEIPT_WINDOW_BEFORE_SECONDS,
			recorded_to:
				(intent.completed_at ?? nowUnix()) + RECEIPT_WINDOW_AFTER_SECONDS,
		})
	).filter(
		(receipt) =>
			!siblingReceipts.has(receipt.provider_transaction_id) &&
			(receipt.payer_phone_number_is_masked ||
				!receipt.normalized_payer_phone_number ||
				receipt.normalized_payer_phone_number === phone),
	);
	// Two equally good matches mean the wrong customer could be refunded, so wait for a better signal.
	const [match] = candidates;
	if (!match || candidates.length > 1) return null;

	return runWithTransaction(adapter, async () => {
		const claimed = await internalAdapter.claimPaymentReceipt(
			match.id,
			intent.id,
		);
		if (!claimed) return null;
		await internalAdapter.updatePaymentIntent(intent.id, {
			provider_metadata: {
				...stkProviderMetadataSchema.parse(intent.provider_metadata),
				provider_receipt_number: claimed.provider_transaction_id,
			},
		});
		return claimed.provider_transaction_id;
	});
};

/**
 * The M-PESA transaction id a reversal must name, or null while an STK payment's receipt is still unknown.
 * A status-query settlement carries only the CheckoutRequestID, which Daraja cannot reverse.
 */
export const resolveReversalTransactionId = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	intent: ReversibleIntent,
): Promise<string | null> => {
	const receipt = stkReceiptNumber(intent);
	if (receipt) return receipt;
	const { checkout_request_id: checkoutRequestId } =
		stkProviderMetadataSchema.parse(intent.provider_metadata);
	if (!intent.provider_transaction_id) return null;
	if (checkoutRequestId !== intent.provider_transaction_id) {
		return intent.provider_transaction_id;
	}
	return claimPulledReceipt(internalAdapter, adapter, intent);
};
