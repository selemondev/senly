import { PaymentProviders } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { nowUnix } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { receiptPayerFitsIntentPhone } from "@/core/payments/receipt-payer-phone";
import {
	parseStkCallbackBody,
	stkCallbackSchema,
} from "@/core/providers/daraja/contracts";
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

const stkCallbackSummarySchema = z.object({
	checkout_request_id: z.string(),
	provider_receipt_number: z.string().min(1),
});

const stkCallbackReceipt = (rawPayload: string) => {
	const payload: unknown = JSON.parse(rawPayload);
	const summary = stkCallbackSummarySchema.safeParse(payload);
	if (summary.success) return summary.data;
	if (!stkCallbackSchema.safeParse(payload).success) return null;
	const callback = parseStkCallbackBody(payload);
	return callback.provider_receipt_number
		? {
				checkout_request_id: callback.checkout_request_id,
				provider_receipt_number: callback.provider_receipt_number,
			}
		: null;
};

export const ownStkCallbackReceipts = async (
	adapter: DBAdapter,
	intent: { id: string; checkoutRequestId: string },
) => {
	const records = await getAdapterOperations(adapter).findMany(
		"provider_event_records",
		[
			{ field: "event_type", value: "stk.callback" },
			{ field: "payment_intent_id", value: stripPrefix(intent.id) },
			{
				field: "raw_payload",
				value: intent.checkoutRequestId,
				operator: "contains",
			},
		],
		{ limit: 20 },
	);
	return records.flatMap((record) => {
		const reported = stkCallbackReceipt(String(record.raw_payload));
		return reported?.checkout_request_id === intent.checkoutRequestId
			? [reported.provider_receipt_number]
			: [];
	});
};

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
	const candidatesFor = async (paymentReference: string) => {
		const fitting = (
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
		if (fitting.length === 0 || !intent.provider_transaction_id) return fitting;
		const ownReceipts = await ownStkCallbackReceipts(adapter, {
			id: intent.id,
			checkoutRequestId: intent.provider_transaction_id,
		});
		return fitting.filter((receipt) =>
			ownReceipts.every((own) => own === receipt.provider_transaction_id),
		);
	};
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
