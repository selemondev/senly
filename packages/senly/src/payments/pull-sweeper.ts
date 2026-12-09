import type { LogFieldInput } from "@senly/logger";
import type { SettledProviderCallbackOutcome } from "@senly/machines";
import { type Currency, ProviderCallbackOutcome } from "@senly/shared";
import * as z from "zod";

import type { ProviderCalls } from "@/core/circuit-breaker/provider-call-policy";
import type { ProviderWatchCursorMethods } from "@/core/db/adapters/internal/provider-watch-cursors";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import type {
	ObserveStream,
	ProviderAsset,
	TransferFact,
} from "@/core/payments/contract";
import {
	type CallbackLogContext,
	receiptLinks,
	recordCallbackOutcome,
} from "@/core/payments/inbound/callback-log";
import {
	ingestObservedTransfers,
	type ObservedTransferContext,
} from "@/core/payments/inbound/observed-transfer";
import {
	readWindowStream,
	type WindowStreamReadResult,
} from "@/core/payments/observe/window-stream";
import { DARAJA_CATALOG_NETWORK } from "@/core/providers/catalog";
import {
	formatDarajaPullWindowDate,
	parseDarajaTimestamp,
} from "@/core/providers/daraja/time";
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

export const formatPullWindowDate = (epochMs: number): string =>
	formatDarajaPullWindowDate(epochMs);

const pullTransferFactsSchema = z.object({
	trx_date: z.string().optional(),
	transaction_at: z.number().nullable().optional(),
	transaction_type: z.string().optional(),
	bill_ref_number: z.string().optional(),
});

export const pulledTransactionFromTransferFact = (
	fact: TransferFact,
	asset: Pick<ProviderAsset, "decimals" | "step" | "unit">,
): ParsedPullTransaction => {
	const parsed = pullTransferFactsSchema.safeParse(fact.facts);
	const details = parsed.success ? parsed.data : {};
	return {
		transaction_id: fact.transaction,
		trx_date: details.trx_date ?? "",
		transaction_at:
			details.transaction_at === undefined
				? fact.occurredAt.getTime()
				: details.transaction_at,
		msisdn: fact.from ?? "",
		transaction_type: details.transaction_type ?? "",
		bill_ref_number: details.bill_ref_number ?? fact.matchKeys[0] ?? "",
		amount: fromBaseUnits(fact.amount, asset).value.amount,
	};
};

export interface SweepWindowStreamPullInput {
	context: ObservedTransferContext & {
		internalAdapter: ObservedTransferContext["internalAdapter"] &
			Pick<
				ProviderWatchCursorMethods,
				| "findProviderWatchCursor"
				| "advanceProviderWatchCursor"
				| "failProviderWatchCursor"
			>;
	};
	provider: string;
	stream: ObserveStream;
	account: string;
	asset: Pick<ProviderAsset, "decimals" | "step" | "unit">;
	currency: Currency;
	now: Date;
	calls: Pick<ProviderCalls, "head" | "scan">;
	recover: (tx: ParsedPullTransaction) => Promise<PulledRecoveryOutcome>;
}

export const sweepWindowStreamPull = (
	input: SweepWindowStreamPullInput,
): Promise<WindowStreamReadResult> =>
	readWindowStream({
		provider: input.provider,
		stream: input.stream,
		account: input.account,
		now: input.now,
		head: (stream, now) => input.calls.head(stream, now),
		scan: (scanInput) => input.calls.scan(scanInput),
		cursors: input.context.internalAdapter,
		logger: input.context.logger,
		storeFacts: (facts) =>
			ingestObservedTransfers({
				context: input.context,
				provider: input.provider,
				kind: input.stream.id,
				asset: input.asset,
				currency: input.currency,
				now: input.now,
				facts,
				apply: (fact) =>
					input.recover(pulledTransactionFromTransferFact(fact, input.asset)),
			}),
	});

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
	// STRUCTURAL: awaited only for completion; callers return queue job records that Promise<void> would reject.
	reschedule: (
		data: C2BConfirmationVerificationJobData,
		delayMs: number,
	) => Promise<unknown>;
	maxPages?: number;
	logger?: {
		warn: (message: string, fields?: LogFieldInput) => void;
	};
}

export const verifyC2BConfirmation = async (
	job: C2BConfirmationVerificationJobData,
	deps: VerifyC2BConfirmationDeps,
): Promise<C2BVerificationOutcome> => {
	const retry = async (
		reason: string,
		fields?: LogFieldInput,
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
			error: {
				message: error instanceof Error ? error.message : String(error),
			},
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
		...(await receiptLinks(
			context,
			"DARAJA",
			DARAJA_CATALOG_NETWORK.id,
			job.transaction_id,
		)),
		outcome: PULLED_RECOVERY_OUTCOMES[outcome],
	});
};
