import { ApiError } from "@senly/errors";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { now, nowUnix } from "@/core/context/clock";
import {
	type CustomerBalanceMovement,
	creditBalance,
} from "@/core/customer-balance";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { quantizeToShillingMinorUnits } from "@/core/payments/money-scale";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

const reconciliationSchema = z.object({
	receipt_number: z.string().min(1),
	holder_payment_intent_id: z.string().min(1),
	flagged_at: z.number().int(),
	credited_at: z.number().int().optional(),
	balance_transaction_id: z.string().min(1).optional(),
});

export type StkReconciliation = z.infer<typeof reconciliationSchema>;

export type StkReconciliationEventData = {
	payment_intent_id: string;
	receipt_number: string;
	holder_payment_intent_id: string;
};

const providerMetadataSchema = z.looseObject({
	reconciliation: reconciliationSchema.optional().catch(undefined),
});

type IntentMetadata = Pick<PaymentIntentResponse, "provider_metadata">;

export const stkReconciliation = (
	intent: IntentMetadata,
): StkReconciliation | null =>
	providerMetadataSchema.safeParse(intent.provider_metadata).data
		?.reconciliation ?? null;

export const flagStkReconciliation = async (
	internalAdapter: InternalAdapter,
	intent: Pick<PaymentIntentResponse, "id" | "provider_metadata">,
	receipt: { receiptNumber: string; holderPaymentIntentId: string },
): Promise<StkReconciliationEventData | null> => {
	const current = stkReconciliation(intent);
	if (current?.credited_at !== undefined) return null;
	const holder = addPrefix("payment_intents", receipt.holderPaymentIntentId);
	const reconciliation: StkReconciliation = {
		receipt_number: receipt.receiptNumber,
		holder_payment_intent_id: holder,
		flagged_at: current?.flagged_at ?? nowUnix(),
	};
	await internalAdapter.updatePaymentIntent(intent.id, {
		provider_metadata: {
			...providerMetadataSchema.parse(intent.provider_metadata ?? {}),
			reconciliation,
		},
		reconciliation_required_at: now(),
	});
	return {
		payment_intent_id: addPrefix("payment_intents", intent.id),
		receipt_number: receipt.receiptNumber,
		holder_payment_intent_id: holder,
	};
};

export type ReconciledPaymentIntentCredit = {
	paymentIntent: PaymentIntentResponse;
	movement: CustomerBalanceMovement | null;
};

export const creditReconciledPaymentIntent = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	intentId: string,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<ReconciledPaymentIntentCredit> =>
	runWithTransaction(
		adapter,
		async () => {
			const intent = await internalAdapter.findPaymentIntentById(intentId);
			if (!intent) {
				throw new ApiError(
					`Payment intent ${intentId} not found`,
					"PAYMENT_INTENT_NOT_FOUND",
					404,
				);
			}
			const reconciliation = stkReconciliation(intent);
			if (!reconciliation) {
				throw new ApiError(
					`Payment intent ${intentId} has no unreconciled M-PESA payment`,
					"PAYMENT_INTENT_RECONCILIATION_NOT_REQUIRED",
					409,
				);
			}
			if (reconciliation.credited_at !== undefined) {
				return { paymentIntent: intent, movement: null };
			}
			const movement = await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					amount: quantizeToShillingMinorUnits(intent.amount),
					paymentIntentId: intent.id,
					idempotencyKey: `stk_reconciliation:${stripPrefix(intent.id)}`,
					description: `M-PESA prompt payment that repeated paybill receipt ${reconciliation.receipt_number}`,
				},
				writer,
			);
			const paymentIntent = await internalAdapter.updatePaymentIntent(
				intent.id,
				{
					provider_metadata: {
						...providerMetadataSchema.parse(intent.provider_metadata ?? {}),
						reconciliation: {
							...reconciliation,
							credited_at: nowUnix(),
							balance_transaction_id: movement.transaction.id,
						},
					},
					reconciliation_required_at: null,
				},
			);
			return { paymentIntent, movement };
		},
		{ requireTransaction: true },
	);
