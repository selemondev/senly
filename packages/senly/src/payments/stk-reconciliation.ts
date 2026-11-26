import { ApiError } from "@senly/errors";
import * as z from "zod";

import { now, nowUnix } from "@/core/context/clock";
import {
	type CustomerBalanceMovement,
	creditBalance,
} from "@/core/customer-balance";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import {
	defaultAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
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

export type StkReconciliationOutcome = {
	event: StkReconciliationEventData;
	movement: CustomerBalanceMovement | null;
};

export const flagStkReconciliation = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	intent: Pick<
		PaymentIntentResponse,
		| "id"
		| "customer_id"
		| "amount"
		| "currency"
		| "provider"
		| "provider_metadata"
	>,
	receipt: {
		receiptNumber: string;
		holderPaymentIntentId: string;
		sameMoney: boolean;
	},
	writer: { apiVersion: string; requestId?: string | null },
): Promise<StkReconciliationOutcome | null> => {
	if (stkReconciliation(intent)) return null;
	const holder = addPrefix("payment_intents", receipt.holderPaymentIntentId);
	const movement = receipt.sameMoney
		? null
		: await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					fundedByProvider: ledgerNetwork(intent.provider),
					amount: quantizeToAmountStep(
						intent.amount,
						defaultAmountStep(intent.currency),
					),
					currency: intent.currency,
					paymentIntentId: intent.id,
					idempotencyKey: `stk_reconciliation:${stripPrefix(intent.id)}`,
					description: `M-PESA prompt payment that repeated paybill receipt ${receipt.receiptNumber}`,
				},
				writer,
			).catch((error: unknown) => {
				if (
					error instanceof ApiError &&
					error.errorCode === "CUSTOMER_NOT_FOUND"
				) {
					return null;
				}
				throw error;
			});
	const flaggedAt = nowUnix();
	const reconciliation: StkReconciliation = {
		receipt_number: receipt.receiptNumber,
		holder_payment_intent_id: holder,
		flagged_at: flaggedAt,
	};
	if (movement) {
		reconciliation.credited_at = flaggedAt;
		reconciliation.balance_transaction_id = movement.transaction.id;
	}
	await internalAdapter.updatePaymentIntent(intent.id, {
		provider_metadata: {
			...providerMetadataSchema.parse(intent.provider_metadata ?? {}),
			reconciliation,
		},
		reconciliation_required_at: now(),
	});
	return {
		event: {
			payment_intent_id: addPrefix("payment_intents", intent.id),
			receipt_number: receipt.receiptNumber,
			holder_payment_intent_id: holder,
		},
		movement,
	};
};
