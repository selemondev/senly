import type { LogFieldInput } from "@senly/logger";
import { ProviderCallbackOutcome } from "@senly/shared";

import { now } from "@/core/context/clock";
import {
	type CallbackLogContext,
	receiptLinks,
	recordCallbackOutcome,
} from "@/core/payments/inbound/callback-log";
import {
	countSettleCheck,
	foldSettleChecks,
	UNAVAILABLE_CHECK_RETRY_MS,
} from "@/core/payments/settle-check";
import { DARAJA_CATALOG_NETWORK } from "@/core/providers/catalog";
import type { UnverifiedC2BReason } from "@/core/providers/daraja/status-query";
import type {
	InternalAdapter,
	PaymentReceiptRecord,
} from "@/core/types/context";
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
export const FINAL_CHECK_AT_MS = 20 * HOUR_MS + 10 * MINUTE_MS;
export const UNVERIFIED_REVIEW_ATTEMPT = C2B_STATUS_QUERY_AT_MS.length;

export type C2BStatusVerificationOutcome =
	| "settled"
	| "rescheduled"
	| "stored_unverified"
	| "contradicted"
	| "conflicting"
	| "unavailable"
	| "unsettled";

export interface VerifyC2BWithTransactionStatusDeps {
	isSettled: (transactionId: string) => Promise<boolean>;
	isContradicted: (transactionId: string) => Promise<boolean>;
	isConflicting: (transactionId: string) => Promise<boolean>;
	// STRUCTURAL: awaited only for completion; callers return provider query responses that Promise<void> would reject.
	query: (job: C2BTransactionStatusVerificationJobData) => Promise<unknown>;
	isUnavailable: (error: Error) => boolean;
	// STRUCTURAL: awaited only for completion; callers return queue job records that Promise<void> would reject.
	reschedule: (
		data: C2BTransactionStatusVerificationJobData,
		delayMs: number,
	) => Promise<unknown>;
	// STRUCTURAL: awaited only for completion; callers return stored receipt records that Promise<void> would reject.
	storeUnverified: (
		job: C2BTransactionStatusVerificationJobData,
		reason: UnverifiedC2BReason,
	) => Promise<unknown>;
	review: (
		job: C2BTransactionStatusVerificationJobData,
	) => Promise<PaymentReceiptRecord | null>;
	logger?: {
		warn: (message: string, fields?: LogFieldInput) => void;
		error: (message: string, fields?: LogFieldInput) => void;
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

	const endSchedule = async () => {
		const reviewed = await deps.review(job);
		deps.logger?.error(
			reviewed
				? "C2B verification: no Transaction Status Result settled the payment within 20 hours; the receipt moved to review as unverified"
				: "C2B verification: no Transaction Status Result settled the payment within 20 hours",
			{
				code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
				transactionId: job.transaction_id,
				billRefNumber: job.confirmation.BillRefNumber,
				attempt: job.attempt,
			},
		);
		return "unsettled" as const;
	};

	const queryAt = C2B_STATUS_QUERY_AT_MS[job.attempt];
	if (queryAt === undefined) return endSchedule();

	if (job.attempt === STORE_UNVERIFIED_ATTEMPT && !job.retry) {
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

	let ran = true;
	try {
		await deps.query(job);
	} catch (error) {
		ran = !(error instanceof Error && deps.isUnavailable(error));
		deps.logger?.warn(
			"C2B verification: the Daraja transaction status query failed",
			{
				transactionId: job.transaction_id,
				attempt: job.attempt,
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			},
		);
	}

	const check = foldSettleChecks([
		{
			source: "transaction_status",
			outcome: ran ? "inconclusive" : "unavailable",
		},
	]);
	const { counts, alert } = countSettleCheck(
		job.checks,
		check,
		now().getTime(),
	);
	if (alert) {
		deps.logger?.error(
			"Settle checks for this payment could not run for 30 minutes; the payment network is unreachable",
			{
				code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
				source: "transaction_status",
				transactionId: job.transaction_id,
				unavailableChecks: counts.unavailable_checks,
				since: new Date(
					counts.unavailable_since ?? counts.first_checked_at,
				).toISOString(),
			},
		);
	}

	if (check.outcome === "unavailable") {
		if (now().getTime() - counts.first_checked_at >= FINAL_CHECK_AT_MS) {
			return endSchedule();
		}
		await deps.reschedule(
			{ ...job, checks: counts, retry: true },
			UNAVAILABLE_CHECK_RETRY_MS,
		);
		return "unavailable";
	}

	await deps.reschedule(
		{ ...job, attempt: job.attempt + 1, checks: counts, retry: false },
		(C2B_STATUS_QUERY_AT_MS[job.attempt + 1] ?? FINAL_CHECK_AT_MS) - queryAt,
	);
	return job.attempt === STORE_UNVERIFIED_ATTEMPT && !job.retry
		? "stored_unverified"
		: "rescheduled";
};

export const reviewUnverifiedC2BReceipt = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentReceiptByProviderTransactionId" | "reviewPaymentReceipt"
	>,
	transactionId: string,
) => {
	const receipt =
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			DARAJA_CATALOG_NETWORK.id,
			transactionId,
		);
	return receipt
		? internalAdapter.reviewPaymentReceipt(receipt.id, "unverified")
		: null;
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

	const links = await receiptLinks(
		context,
		"DARAJA",
		DARAJA_CATALOG_NETWORK.id,
		job.transaction_id,
	);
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
