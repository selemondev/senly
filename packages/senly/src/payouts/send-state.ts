import { payoutLifecycle } from "@senly/machines/payout/payout.transition.machine";
import type {
	PayoutSendEvent,
	PayoutSendState,
} from "@senly/machines/payout_send/payout_send.machine";
import { payoutSendLifecycle } from "@senly/machines/payout_send/payout_send.transition.machine";
import { PayoutStatus } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import {
	readSendState,
	whenSendStateUnreadable,
} from "@/core/payments/send-state";
import { isInitiationOutcomeUnknown } from "@/core/providers/daraja/initiation-outcome";
import type {
	InternalAdapter,
	PaymentContext,
	PayoutRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

export const PAYOUT_REQUESTED_AT = "payout_requested_at_ms";

export const PAYOUT_STATUS_STALE_AFTER_MS = 30 * 60_000;

export const FAILABLE_PAYOUT_STATUSES = payoutLifecycle.sources({
	type: "PAYOUT_FAILED",
});

export const SUCCEEDABLE_PAYOUT_STATUSES = payoutLifecycle.sources({
	type: "PAYOUT_SUCCEEDED",
});

const sendStateFieldsSchema = z.object({
	[PAYOUT_REQUESTED_AT]: z.number().optional(),
	payout_attempts: z.number().int().optional(),
});

const reconciliationSchema = z.object({
	reconciliation: z
		.looseObject({
			reason: z.string().optional().catch(undefined),
			pending: z.boolean().optional().catch(undefined),
		})
		.nullish()
		.catch(undefined),
});

export const payoutSendStateFields = (payout: { provider_metadata: unknown }) =>
	readSendState("payout", sendStateFieldsSchema, payout.provider_metadata);

export const payoutReconciliation = (payout: { provider_metadata: unknown }) =>
	reconciliationSchema.safeParse(payout.provider_metadata ?? {}).data
		?.reconciliation ?? undefined;

export const isPayoutReconciliationPending = (payout: {
	provider_metadata: unknown;
}) => payoutReconciliation(payout)?.pending === true;

const isRequestOutstanding = (payout: { provider_metadata: unknown }) =>
	payoutSendStateFields(payout)[PAYOUT_REQUESTED_AT] !== undefined ||
	isInitiationOutcomeUnknown(payout.provider_metadata);

export const payoutSendState = (
	payout: Pick<
		PayoutRecord,
		"status" | "conversation_id" | "provider_metadata"
	>,
): PayoutSendState => {
	if (payout.status !== PayoutStatus.PROCESSING) return "not_processing";
	if (!payout.conversation_id) {
		if (!isRequestOutstanding(payout)) return "unsent";
		return isInitiationOutcomeUnknown(payout.provider_metadata)
			? "outcome_unknown"
			: "requested";
	}
	return isPayoutReconciliationPending(payout)
		? "reconciliation_pending"
		: "acknowledged";
};

export const isPayoutUnsent = (payout: PayoutRecord) =>
	payoutSendState(payout) === "unsent";

type PayoutChange = Parameters<InternalAdapter["updatePayout"]>[1];

export const changePayoutUnderLock = (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	payoutId: string,
	event: PayoutSendEvent,
	change: (current: PayoutRecord, next: PayoutSendState) => PayoutChange | null,
) =>
	runWithTransaction(
		adapter,
		async () => {
			const current = await internalAdapter.lockPayout(payoutId);
			if (!current) return null;
			const state = payoutSendState(current);
			if (!payoutSendLifecycle.can(state, event)) return null;
			const data = change(
				current,
				payoutSendLifecycle.transition(state, event),
			);
			return data ? internalAdapter.updatePayout(payoutId, data) : null;
		},
		{ requireTransaction: true },
	);

export const claimPayoutRequest = (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	payoutId: string,
) =>
	changePayoutUnderLock(
		adapter,
		internalAdapter,
		payoutId,
		{ type: "REQUEST" },
		(current) => ({
			provider_metadata: {
				...(current.provider_metadata as Record<string, unknown>),
				[PAYOUT_REQUESTED_AT]: realClock.now().getTime(),
				payout_attempts:
					(payoutSendStateFields(current).payout_attempts ?? 0) + 1,
			},
		}),
	);

export const markPayoutResultNotReceived = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	payoutId: string,
	statusQueried: boolean,
) =>
	(await changePayoutUnderLock(
		adapter,
		internalAdapter,
		payoutId,
		{ type: "RESULT_NOT_RECEIVED" },
		(current) => ({
			provider_metadata: {
				...(current.provider_metadata as Record<string, unknown>),
				reconciliation: {
					...payoutReconciliation(current),
					reason:
						payoutReconciliation(current)?.reason ??
						"payout_result_not_received",
					pending: true,
					last_reconcile_attempt_at_ms: realClock.now().getTime(),
					status_query_initiated: statusQueried,
				},
			},
		}),
	)) !== null;

export const hasUnreadablePayoutState = (payout: {
	provider_metadata: unknown;
}) =>
	whenSendStateUnreadable(true, () => {
		payoutSendStateFields(payout);
		return false;
	});

export const holdPayoutSendState = async (
	context: Pick<PaymentContext, "logger" | "paymentRegistry">,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	payoutId: string,
) => {
	const held = await runWithTransaction(
		adapter,
		async () => {
			const payout = await internalAdapter.lockPayout(payoutId);
			if (
				!payout ||
				payout.status !== PayoutStatus.PROCESSING ||
				payout.last_error?.code === "send_state_unreadable"
			) {
				return null;
			}
			return internalAdapter.updatePayout(payoutId, {
				last_error: paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: payout.provider },
					"send_state_unreadable",
					realClock.now(),
				),
			});
		},
		{ requireTransaction: true },
	);
	if (held) {
		context.logger.error(
			"The payout send state in provider_metadata is unreadable. Senly held the payout and sent no B2C request",
			{ payout: { payoutId } },
		);
	}
	return held !== null;
};

export const isPayoutStatusCheckDue = (payout: PayoutRecord) =>
	payout.status === PayoutStatus.PROCESSING &&
	!isPayoutReconciliationPending(payout) &&
	whenSendStateUnreadable(false, () => {
		const state = payoutSendState(payout);
		return state === "acknowledged" || state === "outcome_unknown";
	});
