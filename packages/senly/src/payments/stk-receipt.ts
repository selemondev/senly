import { PaymentProviders } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { nowUnix } from "@/core/context/clock";
import { receiptPayerFitsIntentPhone } from "@/core/payments/receipt-payer-phone";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { DBAdapter } from "@/core/types/db/adapter";

import {
	announceLinkedPaymentReceipt,
	type LinkedReceiptContext,
} from "./linked-payment-receipt";
import { quantizeToShillingMinorUnits } from "./money-scale";
import { isClaimableReceipt } from "./payment-receipt-state";
import { adoptReceiptAsTransactionReference } from "./payment-transaction";

const RECEIPT_WINDOW_BEFORE_SECONDS = 60;
const RECEIPT_WINDOW_AFTER_SECONDS = 10 * 60;

const stkProviderMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().min(1).optional().catch(undefined),
		checkout_request_id: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

export const stkAccountReference = (
	intent: Pick<PaymentIntentResponse, "id">,
) => intent.id.replace(/[^0-9A-Za-z]/g, "").slice(-12);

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
	context: LinkedReceiptContext,
	adapter: DBAdapter,
	intent: ReversibleIntent,
	writer: { apiVersion: string; requestId?: string | null },
) => {
	const { internalAdapter } = context;
	const siblingReceipts = new Set(
		intent.invoice_id
			? (await internalAdapter.findPaymentIntentsByInvoice(intent.invoice_id))
					.map(stkReceiptNumber)
					.filter((receipt) => receipt !== null)
			: [],
	);
	const candidatesFor = async (paymentReference: string) =>
		(
			await internalAdapter.findUnclaimedPaymentReceipts({
				provider: PaymentProviders.DARAJA,
				payment_reference: paymentReference,
				amount: quantizeToShillingMinorUnits(intent.amount),
				recorded_from: intent.created_at - RECEIPT_WINDOW_BEFORE_SECONDS,
				recorded_to:
					(intent.completed_at ?? nowUnix()) + RECEIPT_WINDOW_AFTER_SECONDS,
			})
		).filter(
			(receipt) =>
				isClaimableReceipt(receipt) &&
				!siblingReceipts.has(receipt.provider_transaction_id) &&
				receiptPayerFitsIntentPhone(receipt, intent.phone_number),
		);
	const current = await candidatesFor(stkAccountReference(intent));
	const candidates = current.length
		? current
		: await candidatesFor(
				(intent.invoice_id ?? intent.subscription_id ?? intent.id).slice(0, 12),
			);
	const [match] = candidates;
	if (!match || candidates.length > 1) return null;

	return runWithTransaction(
		adapter,
		async () => {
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
			await adoptReceiptAsTransactionReference(
				internalAdapter,
				intent.id,
				claimed.provider_transaction_id,
			);
			await announceLinkedPaymentReceipt(context, claimed, writer);
			return claimed.provider_transaction_id;
		},
		{ requireTransaction: true },
	);
};

export const resolveReversalTransactionId = async (
	context: LinkedReceiptContext,
	adapter: DBAdapter,
	intent: ReversibleIntent,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<string | null> => {
	const receipt = stkReceiptNumber(intent);
	if (receipt) return receipt;
	const { checkout_request_id: checkoutRequestId } =
		stkProviderMetadataSchema.parse(intent.provider_metadata);
	if (!intent.provider_transaction_id) return null;
	if (checkoutRequestId !== intent.provider_transaction_id) {
		return intent.provider_transaction_id;
	}
	return claimPulledReceipt(context, adapter, intent, writer);
};
