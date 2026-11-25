import type { SettledProviderCallbackOutcome } from "@senly/machines";
import { ProviderCallbackOutcome } from "@senly/shared";

import {
	type CallbackLogContext,
	receiptLinks,
	recordCallbackOutcome,
} from "@/core/payments/inbound/callback-log";
import { parseDarajaTimestamp } from "@/core/providers/daraja/time";
import type {
	ParsedPullTransaction,
	ParsedPullTransactions,
} from "@/core/providers/daraja/types";
import type { InternalAdapter } from "@/core/types/context";
import type { C2BConfirmationVerificationJobData } from "@/core/types/queues.interface";

export type PulledRecoveryOutcome = "recovered" | "duplicate" | "unmatched";

export const PULLED_RECOVERY_OUTCOMES: Readonly<
	Record<PulledRecoveryOutcome, SettledProviderCallbackOutcome>
> = {
	recovered: ProviderCallbackOutcome.PROCESSED,
	duplicate: ProviderCallbackOutcome.DUPLICATE,
	unmatched: ProviderCallbackOutcome.UNMATCHED,
};

export const PULL_MAX_PAGES = 1000;

export const PULL_RECOVERY_SWEEP_EVERY_MS = 10 * 60_000;

export interface PulledTransactionsSummary {
	pages: number;
	truncated: boolean;
	transactions: number;
	recovered: number;
	duplicates: number;
	unmatched: number;
	errors: number;
}

export interface SweepPulledTransactionsDeps {
	pullPage: (offset: number) => Promise<ParsedPullTransactions>;
	recover: (tx: ParsedPullTransaction) => Promise<PulledRecoveryOutcome>;
	record?: (
		tx: ParsedPullTransaction,
		outcome: Exclude<PulledRecoveryOutcome, "duplicate">,
	) => Promise<void>;
	pageSize?: number;
	maxPages?: number;
	logger?: {
		warn: (message: string, fields?: Record<string, unknown>) => void;
	};
}

export const sweepPulledTransactions = async (
	deps: SweepPulledTransactionsDeps,
): Promise<PulledTransactionsSummary> => {
	const summary: PulledTransactionsSummary = {
		pages: 0,
		truncated: false,
		transactions: 0,
		recovered: 0,
		duplicates: 0,
		unmatched: 0,
		errors: 0,
	};
	const maxPages = deps.maxPages ?? PULL_MAX_PAGES;
	let offset = 0;
	let exhausted = false;

	for (let page = 0; page < maxPages; page++) {
		const result = await deps.pullPage(offset);
		summary.pages++;

		if (result.total_returned === 0) {
			if (result.response_code !== "1001") {
				deps.logger?.warn(
					"Pull sweep: stopped on an empty page with a non-1001 response code (possible provider error)",
					{ responseCode: result.response_code, offset, ...summary },
				);
			}
			exhausted = true;
			break;
		}

		for (const tx of result.transactions) {
			summary.transactions++;
			try {
				const outcome = await deps.recover(tx);
				if (outcome === "recovered") summary.recovered++;
				else if (outcome === "duplicate") summary.duplicates++;
				else summary.unmatched++;
				if (outcome !== "duplicate") await deps.record?.(tx, outcome);
			} catch (error) {
				summary.errors++;
				deps.logger?.warn(
					"Pull sweep: failed to recover a pulled transaction (skipped)",
					{
						transactionId: tx.transaction_id,
						error: error instanceof Error ? error.message : String(error),
					},
				);
			}
		}

		if (deps.pageSize != null && result.total_returned < deps.pageSize) {
			exhausted = true;
			break;
		}
		offset += result.total_returned;
	}

	if (!exhausted) {
		summary.truncated = true;
		deps.logger?.warn(
			"Pull sweep: hit the max-pages bound; some transactions may not have been swept this run",
			{ maxPages, ...summary },
		);
	}

	return summary;
};

export const formatPullWindowDate = (epochMs: number): string => {
	const eat = new Date(epochMs + 3 * 60 * 60_000);
	const pad = (n: number) => String(n).padStart(2, "0");
	return (
		`${eat.getUTCFullYear()}-${pad(eat.getUTCMonth() + 1)}-${pad(eat.getUTCDate())} ` +
		`${pad(eat.getUTCHours())}:${pad(eat.getUTCMinutes())}:${pad(eat.getUTCSeconds())}`
	);
};

export const C2B_VERIFICATION_RETRY_DELAYS_MS = [30_000, 120_000, 600_000];

const C2B_VERIFICATION_WINDOW_MS = 10 * 60_000;
const PULL_MAX_LOOKBACK_MS = 48 * 60 * 60_000;

export const isBeyondPullLookback = (transactionTime: string, nowMs: number) =>
	parseDarajaTimestamp(transactionTime) * 1000 + C2B_VERIFICATION_WINDOW_MS <
	nowMs - PULL_MAX_LOOKBACK_MS;

export type C2BVerificationOutcome =
	| PulledRecoveryOutcome
	| "rescheduled"
	| "not_found";

export interface VerifyC2BConfirmationDeps {
	nowMs: number;
	pullPage: (
		window: { start_date: string; end_date: string },
		offset: number,
	) => Promise<ParsedPullTransactions>;
	recover: (tx: ParsedPullTransaction) => Promise<PulledRecoveryOutcome>;
	reschedule: (
		data: C2BConfirmationVerificationJobData,
		delayMs: number,
	) => Promise<unknown>;
	maxPages?: number;
	logger?: {
		warn: (message: string, fields?: Record<string, unknown>) => void;
	};
}

export const verifyC2BConfirmation = async (
	job: C2BConfirmationVerificationJobData,
	deps: VerifyC2BConfirmationDeps,
): Promise<C2BVerificationOutcome> => {
	const retry = async (
		reason: string,
		fields?: Record<string, unknown>,
	): Promise<C2BVerificationOutcome> => {
		const delayMs = C2B_VERIFICATION_RETRY_DELAYS_MS[job.attempt];
		if (delayMs === undefined) {
			deps.logger?.warn(
				"C2B verification: gave up before Pull listed the confirmation; the Pull sweep may still settle it",
				{
					transactionId: job.transaction_id,
					attempt: job.attempt,
					reason,
					...fields,
				},
			);
			return "not_found";
		}
		await deps.reschedule({ ...job, attempt: job.attempt + 1 }, delayMs);
		return "rescheduled";
	};

	const transactionMs = parseDarajaTimestamp(job.transaction_time) * 1000;
	const startMs = Math.max(
		transactionMs - C2B_VERIFICATION_WINDOW_MS,
		deps.nowMs - PULL_MAX_LOOKBACK_MS,
	);
	const endMs = Math.min(
		transactionMs + C2B_VERIFICATION_WINDOW_MS,
		deps.nowMs,
	);
	if (startMs > endMs) {
		return retry("outside_pull_window");
	}

	const window = {
		start_date: formatPullWindowDate(startMs),
		end_date: formatPullWindowDate(endMs),
	};
	let pulled: ParsedPullTransaction | undefined;
	try {
		const maxPages = deps.maxPages ?? PULL_MAX_PAGES;
		let offset = 0;
		for (let page = 0; page < maxPages && !pulled; page++) {
			const result = await deps.pullPage(window, offset);
			if (result.total_returned === 0) break;
			pulled = result.transactions.find(
				(tx) => tx.transaction_id === job.transaction_id,
			);
			offset += result.total_returned;
		}
	} catch (error) {
		return retry("pull_failed", {
			error: error instanceof Error ? error.message : String(error),
		});
	}

	if (!pulled) {
		return retry("not_listed");
	}

	if (
		pulled.amount !== job.amount ||
		(job.bill_ref_number !== "" &&
			pulled.bill_ref_number !== job.bill_ref_number)
	) {
		deps.logger?.warn(
			"C2B verification: the confirmation disagrees with Pull; settling from the Pull row",
			{
				transactionId: job.transaction_id,
				confirmationAmount: job.amount,
				pulledAmount: pulled.amount,
				confirmationBillRef: job.bill_ref_number,
				pulledBillRef: pulled.bill_ref_number,
			},
		);
	}

	return deps.recover(pulled);
};

export const recordC2BConfirmationVerificationOutcome = async (
	context: CallbackLogContext & {
		internalAdapter: Pick<
			InternalAdapter,
			"findPaymentReceiptByProviderTransactionId"
		>;
	},
	job: C2BConfirmationVerificationJobData,
	outcome: C2BVerificationOutcome,
): Promise<void> => {
	if (!job.provider_callback_id || outcome === "rescheduled") return;
	if (outcome === "not_found") {
		await recordCallbackOutcome(context, job.provider_callback_id, {
			outcome: ProviderCallbackOutcome.DROPPED,
			outcome_code: "verification_exhausted",
		});
		return;
	}
	await recordCallbackOutcome(context, job.provider_callback_id, {
		...(await receiptLinks(context, "DARAJA", job.transaction_id)),
		outcome: PULLED_RECOVERY_OUTCOMES[outcome],
	});
};
