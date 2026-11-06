import type { PaymentError } from "@senly/errors/types";
import { RefundStatus } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { RefundResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

export const REVERSAL_REQUESTED_AT = "reversal_requested_at_ms";

const sendStateSchema = z.object({
	[REVERSAL_REQUESTED_AT]: z.number().optional(),
	awaiting_receipt: z.boolean().optional(),
	processing_attempt: z.number().int().positive().optional(),
	reversal_attempts: z.number().int().optional(),
});

const sendState = (refund: { provider_metadata: unknown }) =>
	sendStateSchema.safeParse(refund.provider_metadata ?? {}).data ?? {};

export const isReversalRequestOutstanding = (refund: {
	provider_metadata: unknown;
}) => sendState(refund)[REVERSAL_REQUESTED_AT] !== undefined;

export const isRefundUnsent = (refund: RefundResponse) => {
	const state = sendState(refund);
	return (
		refund.status === RefundStatus.PROCESSING &&
		!refund.provider_reference &&
		state[REVERSAL_REQUESTED_AT] === undefined &&
		state.awaiting_receipt !== true
	);
};

export const refundProcessingAttempt = (refund: {
	provider_metadata: unknown;
}) => sendState(refund).processing_attempt ?? 1;

export const nextProcessingAttempt = (refund: RefundResponse) => {
	const stored = sendState(refund).processing_attempt;
	if (stored !== undefined) return stored + 1;
	return refund.status === RefundStatus.FAILED ? 2 : 1;
};

const ATTEMPT_STATE_KEYS = new Set([
	REVERSAL_REQUESTED_AT,
	"awaiting_receipt",
	"originator_conversation_id",
	"conversation_id",
	"reversal_ack",
	"initiation_outcome",
	"resolution",
	"reconciliation",
]);

export const newAttemptMetadata = (
	refund: { provider_metadata: unknown },
	attempt: number,
) => ({
	...Object.fromEntries(
		Object.entries(
			(refund.provider_metadata ?? {}) as Record<string, unknown>,
		).filter(([key]) => !ATTEMPT_STATE_KEYS.has(key)),
	),
	processing_attempt: attempt,
});

export const previousAttemptMetadata = (
	refund: { provider_metadata: unknown },
	attempt: number,
) => ({
	...((refund.provider_metadata ?? {}) as Record<string, unknown>),
	processing_attempt: attempt,
});

export const claimReversalRequest = (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
) =>
	runWithTransaction(adapter, async () => {
		const current = await internalAdapter.lockRefund(refundId);
		if (
			!current ||
			current.status !== RefundStatus.PROCESSING ||
			isReversalRequestOutstanding(current)
		) {
			return null;
		}
		return internalAdapter.updateRefund(refundId, {
			provider_metadata: {
				...(current.provider_metadata as Record<string, unknown>),
				awaiting_receipt: undefined,
				[REVERSAL_REQUESTED_AT]: realClock.now().getTime(),
				reversal_attempts: (sendState(current).reversal_attempts ?? 0) + 1,
			},
		});
	});

export const releaseUnsentRefund = (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
	restore: {
		status: RefundStatus;
		last_error: PaymentError | null;
		provider_reference: string | null;
		provider_metadata: Record<string, unknown>;
	},
) =>
	runWithTransaction(adapter, async () => {
		const current = await internalAdapter.lockRefund(refundId);
		if (!current || !isRefundUnsent(current)) return null;
		return internalAdapter.updateRefundStatusIfCurrent(
			refundId,
			[RefundStatus.PROCESSING],
			{
				status: restore.status,
				last_error: restore.last_error,
				provider_reference: restore.provider_reference,
				provider_metadata: restore.provider_metadata,
			},
		);
	});
