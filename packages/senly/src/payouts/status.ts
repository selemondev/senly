import { PayoutStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import type { DarajaDirectClient } from "@/core/providers/daraja";
import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { outcomeUnknownMetadata } from "@/core/providers/daraja/initiation-outcome";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import { requeuePayoutInitiation } from "@/core/queue/queues/jobs";
import type {
	InternalAdapter,
	PaymentContext,
	PayoutRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PayoutStatusCheckJobData,
} from "@/core/types/queues.interface";

import {
	changePayoutUnderLock,
	hasUnreadablePayoutState,
	holdPayoutSendState,
	markPayoutResultNotReceived,
	PAYOUT_STATUS_STALE_AFTER_MS,
	payoutSendState,
	readPayoutMetadataObject,
} from "./send-state";

type DarajaClientResolver = (
	testClockId: string | null,
) => DarajaDirectClient | Promise<DarajaDirectClient>;

const queryPayoutStatus = async (
	context: Pick<PaymentContext, "options">,
	darajaClientFor: DarajaClientResolver,
	payout: PayoutRecord,
) => {
	await issueTransactionStatusQuery(
		await darajaClientFor(payout.test_clock_id),
		context.options.redis,
		{ original_conversation_id: payout.originator_conversation_id },
		{ signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS) },
	);
};

const isAwaitingOperator = (payout: PayoutRecord) =>
	payout.last_error?.code === "payout_amount_mismatch";

export const handlePayoutStatusCheck = async (
	data: PayoutStatusCheckJobData,
	context: Pick<PaymentContext, "options" | "logger" | "paymentRegistry">,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	darajaClientFor: DarajaClientResolver,
) => {
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	if (
		!payout ||
		payout.status !== PayoutStatus.PROCESSING ||
		hasUnreadablePayoutState(payout) ||
		isAwaitingOperator(payout)
	) {
		return;
	}
	const state = payoutSendState(payout);
	if (state === "unsent" || state === "not_processing") return;
	await queryPayoutStatus(context, darajaClientFor, payout);
	if (state === "requested") {
		await changePayoutUnderLock(
			adapter,
			internalAdapter,
			payout.id,
			{ type: "OUTCOME_UNKNOWN" },
			(current) => ({
				last_error: paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: current.provider },
					"payout_outcome_unknown",
					realClock.now(),
				),
				provider_metadata: {
					...readPayoutMetadataObject(current.provider_metadata),
					...outcomeUnknownMetadata,
				},
			}),
		);
	}
	await markPayoutResultNotReceived(adapter, internalAdapter, payout.id, true);
};

export interface PayoutSweepSummary {
	candidates: number;
	queried: number;
	queryFailed: number;
	errored: number;
	reenqueued: number;
}

export const sweepStalePayouts = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	queues: InternalQueues,
	darajaClientFor: DarajaClientResolver,
	options: {
		limit: number;
		onError: (payoutId: string, error: Error) => void;
	},
): Promise<PayoutSweepSummary> => {
	const staleBefore = new Date(
		realClock.now().getTime() - PAYOUT_STATUS_STALE_AFTER_MS,
	);
	const candidates = await internalAdapter.findStaleProcessingPayouts(
		staleBefore,
		options.limit,
	);
	const summary: PayoutSweepSummary = {
		candidates: candidates.length,
		queried: 0,
		queryFailed: 0,
		errored: 0,
		reenqueued: 0,
	};
	for (const payout of candidates) {
		if (hasUnreadablePayoutState(payout)) {
			await holdPayoutSendState(context, internalAdapter, adapter, payout.id);
			continue;
		}
		if (isAwaitingOperator(payout)) continue;
		try {
			if (payoutSendState(payout) === "unsent") {
				await requeuePayoutInitiation(queues, {
					payout_id: payout.id,
					provider: payout.provider,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
				});
				summary.reenqueued++;
				continue;
			}
			let queried = true;
			try {
				await handlePayoutStatusCheck(
					{ payout_id: payout.id },
					context,
					internalAdapter,
					adapter,
					darajaClientFor,
				);
			} catch (error) {
				queried = false;
				context.logger.warn(
					"Stale payout: provider status query failed; leaving PROCESSING for reconciliation (never failed by age)",
					{
						details: {
							payoutId: payout.id,
							error: error instanceof Error ? error.message : String(error),
						},
					},
				);
				await markPayoutResultNotReceived(
					adapter,
					internalAdapter,
					payout.id,
					false,
				);
			}
			if (queried) summary.queried++;
			else summary.queryFailed++;
		} catch (error) {
			summary.errored++;
			options.onError(
				payout.id,
				error instanceof Error ? error : new Error(String(error)),
			);
		}
	}
	await internalAdapter.touchProcessingPayouts(
		candidates.map((payout) => payout.id),
	);
	return summary;
};
