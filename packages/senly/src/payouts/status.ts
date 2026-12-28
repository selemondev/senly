import { ProviderRequestStatus } from "@senly/machines";

import { realClock } from "@/core/context/clock";
import {
	requeuePayoutInitiation,
	enqueuePayoutCheckJob,
} from "@/core/queue/queues/jobs";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

import { isPayoutUnsent } from "./provider";
import {
	isPayoutReconciliationPending,
	PAYOUT_STATUS_STALE_AFTER_MS,
} from "./send-state";
export interface PayoutSweepSummary {
	candidates: number;
	queried: number;
	errored: number;
	reenqueued: number;
}

export const sweepStalePayouts = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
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
		errored: 0,
		reenqueued: 0,
	};

	for (const payout of candidates) {
		try {
			if (
				!context.paymentRegistry.configured ||
				isPayoutReconciliationPending(payout)
			)
				continue;
			const state = await internalAdapter.findPayoutSendState(payout.id);
			if (
				!state?.configured ||
				state.reference !== payout.originator_conversation_id
			)
				continue;
			if (state.send_status === ProviderRequestStatus.NOT_SENT) {
				if (!isPayoutUnsent(context, payout, state)) continue;
				await requeuePayoutInitiation(queues, { payout_id: payout.id });
				summary.reenqueued++;
			} else if (state.send_status !== ProviderRequestStatus.EXHAUSTED) {
				await enqueuePayoutCheckJob(queues, {
					payout_id: payout.id,
					attempt: 0,
				});
				summary.queried++;
			}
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
