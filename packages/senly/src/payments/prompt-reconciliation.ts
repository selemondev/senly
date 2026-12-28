import { ApiError } from "@senly/errors";
import * as z from "zod";

import { now, nowUnix } from "@/core/context/clock";
import {
	type CustomerBalanceMovement,
	creditBalance,
} from "@/core/customer-balance";
import { attemptProviderMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	readIntentProviderState,
	requireIntentProvider,
} from "@/core/payments/attempts/intent-provider-state";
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

export type PromptReconciliation = z.infer<typeof reconciliationSchema>;

export type PromptReconciliationEventData = {
	payment_intent_id: string;
	receipt_number: string;
	holder_payment_intent_id: string;
};

const providerMetadataSchema = z.looseObject({
	reconciliation: reconciliationSchema.optional().catch(undefined),
});

type IntentMetadata = { provider_metadata?: unknown; raw?: unknown };

export const promptReconciliation = (
	intent: IntentMetadata,
): PromptReconciliation | null =>
	providerMetadataSchema.safeParse(intent.provider_metadata ?? intent.raw).data
		?.reconciliation ?? null;

export type PromptReconciliationOutcome = {
	event: PromptReconciliationEventData;
	movement: CustomerBalanceMovement | null;
};

export const flagPromptReconciliation = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	intent: Pick<
		PaymentIntentResponse,
		"id" | "customer_id" | "amount" | "currency"
	> & {
		provider?: string;
		provider_metadata?: unknown;
	},
	receipt: {
		receiptNumber: string;
		holderPaymentIntentId: string;
		sameMoney: boolean;
	},
	writer: { apiVersion: string; requestId?: string | null },
): Promise<PromptReconciliationOutcome | null> => {
	const state = await readIntentProviderState(internalAdapter, intent.id);
	const intentProvider = intent.provider ?? state.provider;
	const intentMetadata =
		intent.provider_metadata !== undefined
			? intent.provider_metadata
			: (attemptProviderMetadata(state.attempt ?? undefined) ?? {});
	if (promptReconciliation({ provider_metadata: intentMetadata })) return null;
	const holder = addPrefix("payment_intents", receipt.holderPaymentIntentId);
	let movement: CustomerBalanceMovement | null = null;
	if (!receipt.sameMoney) {
		try {
			movement = await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					fundedByProvider: ledgerNetwork(
						requireIntentProvider(intentProvider),
					),
					amount: quantizeToAmountStep(
						intent.amount,
						defaultAmountStep(intent.currency),
					),
					currency: intent.currency,
					paymentIntentId: intent.id,
					idempotencyKey: `stk_reconciliation:${stripPrefix(intent.id)}`,
					description: `Payment prompt that repeated transfer receipt ${receipt.receiptNumber}`,
				},
				writer,
			);
		} catch (error) {
			if (
				!(error instanceof ApiError && error.errorCode === "CUSTOMER_NOT_FOUND")
			) {
				throw error;
			}
		}
	}
	const flaggedAt = nowUnix();
	const reconciliation: PromptReconciliation = {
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
			...providerMetadataSchema.parse(intentMetadata),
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
