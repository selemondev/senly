import * as z from "zod";

import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix } from "@/core/db/utils";
import type { PaymentIntentAttemptsRow } from "@/core/invariants";
import {
	earlierCheckoutRequestIds,
	initiationAttempt,
	promptPhoneNumbers,
	stkAttemptPhase,
} from "@/core/payments/initiation-attempt";
import { whenSendStateUnreadable } from "@/core/payments/send-state";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";

type Timestamp = Date | string | null;

export type ParityIntentSource = {
	id: string;
	status: string;
	payment_provider: string;
	phone_number: string;
	provider_transaction_id: string | null;
	provider_metadata: unknown;
	last_error: unknown;
	dunning_attempt: number | null;
	status_checked_at: Timestamp;
	reconciliation_required_at: Timestamp;
};

export type ParityAttemptSource = {
	id: string;
	status: string;
	provider: string;
	provider_reference: string | null;
	payer_identifier: string | null;
	last_error: unknown;
	dunning_attempt: number | null;
	checked_at: Timestamp;
	reconciliation_required_at: Timestamp;
	raw: unknown;
};

const millis = (value: Timestamp) =>
	value === null ? null : new Date(value).getTime();

const heldReferenceSchema = z
	.object({ held_provider_reference: z.string().nullable().catch(null) })
	.catch({ held_provider_reference: null });

export const paymentIntentAttemptsRow = (
	intent: ParityIntentSource,
	latestAttemptId: string | null,
	attempts: readonly ParityAttemptSource[],
): PaymentIntentAttemptsRow => ({
	id: addPrefix("payment_intents", intent.id),
	status: intent.status,
	paymentProvider: intent.payment_provider,
	phoneNumber: intent.phone_number,
	providerTransactionId: intent.provider_transaction_id,
	lastError: intent.last_error ?? null,
	dunningAttempt: intent.dunning_attempt,
	statusCheckedAt: millis(intent.status_checked_at),
	reconciliationRequiredAt: millis(intent.reconciliation_required_at),
	sendPhase: whenSendStateUnreadable(null, () =>
		stkAttemptPhase(intent, initiationAttempt(intent)),
	),
	earlierCheckoutRequestIds: earlierCheckoutRequestIds(intent),
	promptPhoneNumbers: promptPhoneNumbers(intent),
	latestAttemptId:
		latestAttemptId === null
			? null
			: addPrefix("payment_attempts", latestAttemptId),
	attempts: [...attempts]
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.map((attempt) => ({
			id: addPrefix("payment_attempts", attempt.id),
			status: attempt.status,
			provider: attempt.provider,
			providerReference: attempt.provider_reference,
			heldProviderReference: heldReferenceSchema.parse(attempt.raw)
				.held_provider_reference,
			payerIdentifier: attempt.payer_identifier,
			lastError: attempt.last_error ?? null,
			dunningAttempt: attempt.dunning_attempt,
			checkedAt: millis(attempt.checked_at),
			reconciliationRequiredAt: millis(attempt.reconciliation_required_at),
		})),
});

export const readAttemptIntentParity = async (
	adapter: DBAdapter | DBTransactionAdapter,
): Promise<PaymentIntentAttemptsRow[]> => {
	const { findAll, findMany } = getAdapterOperations(adapter);
	const attempts = await findAll("payment_attempts");
	const byIntent = Map.groupBy(attempts, (attempt) =>
		String(attempt.payment_intent_id),
	);
	if (byIntent.size === 0) return [];
	const intentIds = [...byIntent.keys()];
	const intents = await findAll("payment_intents", [
		{ field: "id", value: intentIds, operator: "in" },
	]);
	const progress = await findMany(
		"payment_intent_progress",
		[{ field: "payment_intent_id", value: intentIds, operator: "in" }],
		{ limit: intentIds.length },
	);
	const latest = new Map(
		progress.map((row) => [row.payment_intent_id, row.latest_attempt_id]),
	);
	return intents.map((intent) =>
		paymentIntentAttemptsRow(
			{
				id: intent.id,
				status: intent.status,
				payment_provider: intent.payment_provider,
				phone_number: intent.phone_number,
				provider_transaction_id: intent.provider_transaction_id,
				provider_metadata: intent.provider_metadata,
				last_error: intent.last_error,
				dunning_attempt: intent.dunning_attempt,
				status_checked_at: intent.status_checked_at,
				reconciliation_required_at: intent.reconciliation_required_at,
			},
			latest.get(intent.id) ?? null,
			(byIntent.get(intent.id) ?? []).map((attempt) => ({
				id: attempt.id,
				status: attempt.status,
				provider: attempt.provider,
				provider_reference: attempt.provider_reference,
				payer_identifier: attempt.payer_identifier,
				last_error: attempt.last_error,
				dunning_attempt: attempt.dunning_attempt,
				checked_at: attempt.checked_at,
				reconciliation_required_at: attempt.reconciliation_required_at,
				raw: attempt.raw,
			})),
		),
	);
};
