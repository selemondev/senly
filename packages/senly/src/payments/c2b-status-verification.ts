import { ProviderCallbackOutcome } from "@senly/shared";

import type { CallbackLogContext } from "@/core/providers/daraja/callback-log";
import {
	c2bReceiptLinks,
	recordCallbackOutcome,
} from "@/core/providers/daraja/callback-log";
import type { UnverifiedC2BReason } from "@/core/providers/daraja/status-query";
import type { InternalAdapter } from "@/core/types/context";
import type { C2BTransactionStatusVerificationJobData } from "@/core/types/queues.interface";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const STORE_UNVERIFIED_AT_MS = 22.5 * MINUTE_MS;

export const C2B_STATUS_QUERY_AT_MS = [
	0,
	30_000,
	2.5 * MINUTE_MS,
	12.5 * MINUTE_MS,
	STORE_UNVERIFIED_AT_MS,
	HOUR_MS,
	6 * HOUR_MS,
	20 * HOUR_MS,
];
const STORE_UNVERIFIED_ATTEMPT = C2B_STATUS_QUERY_AT_MS.indexOf(
	STORE_UNVERIFIED_AT_MS,
);
const FINAL_CHECK_AT_MS = 20 * HOUR_MS + 10 * MINUTE_MS;

export type C2BStatusVerificationOutcome =
	| "settled"
	| "rescheduled"
	| "stored_unverified"
	| "contradicted"
	| "conflicting"
	| "unsettled";

export interface VerifyC2BWithTransactionStatusDeps {
	isSettled: (transactionId: string) => Promise<boolean>;
	isContradicted: (transactionId: string) => Promise<boolean>;
	isConflicting: (transactionId: string) => Promise<boolean>;
	query: (job: C2BTransactionStatusVerificationJobData) => Promise<unknown>;
	reschedule: (
		data: C2BTransactionStatusVerificationJobData,
		delayMs: number,
	) => Promise<unknown>;
	storeUnverified: (
		job: C2BTransactionStatusVerificationJobData,
		reason: UnverifiedC2BReason,
	) => Promise<unknown>;
	logger?: {
		warn: (message: string, fields?: Record<string, unknown>) => void;
		error: (message: string, fields?: Record<string, unknown>) => void;
	};
}

export const verifyC2BWithTransactionStatus = async (
	job: C2BTransactionStatusVerificationJobData,
	deps: VerifyC2BWithTransactionStatusDeps,
): Promise<C2BStatusVerificationOutcome> => {
	if (await deps.isSettled(job.transaction_id)) return "settled";

	if (await deps.isConflicting(job.transaction_id)) {
		await deps.storeUnverified(job, "conflicting_confirmations");
		deps.logger?.warn(
			"C2B verification: confirmations for this TransID name different accounts; stored as an unmatched receipt",
			{
				code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
				transactionId: job.transaction_id,
				attempt: job.attempt,
			},
		);
		return "conflicting";
	}

	if (await deps.isContradicted(job.transaction_id)) {
		if (job.attempt < STORE_UNVERIFIED_ATTEMPT) {
			await deps.reschedule(
				{ ...job, attempt: STORE_UNVERIFIED_ATTEMPT },
				STORE_UNVERIFIED_AT_MS - (C2B_STATUS_QUERY_AT_MS[job.attempt] ?? 0),
			);
			return "rescheduled";
		}
		await deps.storeUnverified(job, "contradicted_by_transaction_status");
		deps.logger?.warn(
			"C2B verification: a Transaction Status Result contradicts the payment; stored as an unmatched receipt",
			{
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				transactionId: job.transaction_id,
				attempt: job.attempt,
			},
		);
		return "contradicted";
	}

	const queryAt = C2B_STATUS_QUERY_AT_MS[job.attempt];
	if (queryAt === undefined) {
		deps.logger?.error(
			"C2B verification: no Transaction Status Result settled the payment within 20 hours",
			{
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				transactionId: job.transaction_id,
				billRefNumber: job.confirmation.BillRefNumber,
				attempt: job.attempt,
			},
		);
		return "unsettled";
	}

	if (job.attempt === STORE_UNVERIFIED_ATTEMPT) {
		await deps.storeUnverified(job, "no_transaction_status_result");
		deps.logger?.warn(
			"C2B verification: no Transaction Status Result confirmed the payment yet; stored as an unmatched receipt",
			{
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				transactionId: job.transaction_id,
				attempt: job.attempt,
			},
		);
	}

	try {
		await deps.query(job);
	} catch (error) {
		deps.logger?.warn(
			"C2B verification: the Daraja transaction status query failed",
			{
				transactionId: job.transaction_id,
				attempt: job.attempt,
				error: error instanceof Error ? error.message : String(error),
			},
		);
	}

	await deps.reschedule(
		{ ...job, attempt: job.attempt + 1 },
		(C2B_STATUS_QUERY_AT_MS[job.attempt + 1] ?? FINAL_CHECK_AT_MS) - queryAt,
	);
	return job.attempt === STORE_UNVERIFIED_ATTEMPT
		? "stored_unverified"
		: "rescheduled";
};

export const recordC2BStatusVerificationOutcome = async (
	context: CallbackLogContext & {
		internalAdapter: Pick<
			InternalAdapter,
			"findPaymentReceiptByProviderTransactionId"
		>;
	},
	job: C2BTransactionStatusVerificationJobData,
	outcome: C2BStatusVerificationOutcome,
): Promise<void> => {
	if (!job.provider_callback_id) return;
	if (outcome === "unsettled") {
		await recordCallbackOutcome(context, job.provider_callback_id, {
			outcome: ProviderCallbackOutcome.DROPPED,
			outcome_code: "verification_exhausted",
		});
		return;
	}
	if (
		outcome !== "settled" &&
		outcome !== "contradicted" &&
		outcome !== "conflicting"
	) {
		return;
	}

	const links = await c2bReceiptLinks(context, job.transaction_id);
	await recordCallbackOutcome(
		context,
		job.provider_callback_id,
		outcome === "contradicted"
			? {
					...links,
					outcome: ProviderCallbackOutcome.REFUSED,
					outcome_code: "provider_disagrees",
				}
			: outcome === "conflicting"
				? {
						...links,
						outcome: ProviderCallbackOutcome.UNMATCHED,
						outcome_code: "conflicting_confirmations",
					}
				: { ...links, outcome: ProviderCallbackOutcome.PROCESSED },
	);
};
