import type { PublicLogger } from "@senly/logger";

import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";
import {
	isStkReceiptContradicted,
	issueTransactionStatusQuery,
} from "@/core/providers/daraja/status-query";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { enqueueStkReceiptVerification } from "@/core/queue/queues/jobs";
import type { InternalAdapter } from "@/core/types/context";
import type {
	InternalQueues,
	StkReceiptVerificationJobData,
} from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";

import { stkReceiptNumber } from "./stk-receipt";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const STK_RECEIPT_QUERY_AT_MS = [
	0,
	5 * MINUTE_MS,
	30 * MINUTE_MS,
	2 * HOUR_MS,
	6 * HOUR_MS,
];

export type StkReceiptVerificationOutcome =
	| "settled"
	| "contradicted"
	| "queried"
	| "exhausted";

export type StkReceiptVerificationDeps = {
	internalAdapter: Pick<InternalAdapter, "findPaymentIntentById">;
	queues: InternalQueues;
	redis: Pick<RedisClient, "get" | "set">;
	client: Pick<DarajaClient, "transactionStatusQuery">;
	logger: Pick<PublicLogger, "warn">;
};

export const verifyStkReceipt = async (
	deps: StkReceiptVerificationDeps,
	job: StkReceiptVerificationJobData,
): Promise<StkReceiptVerificationOutcome> => {
	const receipt = job.callback.provider_receipt_number;
	if (!receipt) return "settled";
	const intent = await deps.internalAdapter.findPaymentIntentById(
		job.callback.payment_intent_id,
	);
	if (!intent || stkReceiptNumber(intent)) return "settled";
	if (await isStkReceiptContradicted(deps.redis, intent.id, receipt)) {
		return "contradicted";
	}

	const nextAt = STK_RECEIPT_QUERY_AT_MS[job.attempt + 1];
	if (nextAt !== undefined && !intent.test_clock_id) {
		try {
			await enqueueStkReceiptVerification(
				deps.queues,
				{ ...job, attempt: job.attempt + 1 },
				{ delay: nextAt - (STK_RECEIPT_QUERY_AT_MS[job.attempt] ?? 0) },
			);
		} catch (error) {
			deps.logger.warn("Could not schedule the next STK receipt check", {
				payment: { paymentIntentId: intent.id },
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			});
		}
	}

	try {
		await issueTransactionStatusQuery(
			deps.client,
			deps.redis,
			{ transaction_id: receipt },
			{
				signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
				stkReceipt: { callback: job.callback },
			},
		);
	} catch (error) {
		deps.logger.warn(
			"The Daraja transaction status query for an STK receipt failed",
			{
				payment: { paymentIntentId: intent.id },
				attempt: job.attempt,
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			},
		);
	}
	return nextAt === undefined ? "exhausted" : "queried";
};
