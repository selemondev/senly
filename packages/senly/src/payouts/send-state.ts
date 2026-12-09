import {
	canTransitionProviderRequest,
	type ProviderRequestEvent,
	ProviderRequestStatus,
	transitionProviderRequest,
} from "@senly/machines";
import { payoutLifecycle } from "@senly/machines/payout/payout.transition.machine";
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

const providerMetadataObjectSchema = z.looseObject({});

export const readPayoutMetadataObject = (metadata: unknown) => {
	const parsed = providerMetadataObjectSchema.safeParse(metadata);
	return parsed.success ? parsed.data : {};
};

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

export type PayoutSendState =
	| "not_processing"
	| "unsent"
	| "requested"
	| "outcome_unknown"
	| "acknowledged"
	| "reconciliation_pending";

export type PayoutSendEvent =
	| { type: "PROCESS" }
	| { type: "REQUEST" }
	| { type: "FAIL_UNSENT" }
	| { type: "ACK" }
	| { type: "REJECT" }
	| { type: "RELEASE" }
	| { type: "OUTCOME_UNKNOWN" }
	| { type: "RESULT_NOT_RECEIVED" };

const toProviderRequestStatus = (
	state: PayoutSendState,
): ProviderRequestStatus | null => {
	switch (state) {
		case "unsent":
			return ProviderRequestStatus.NOT_SENT;
		case "requested":
			return ProviderRequestStatus.SENT;
		case "outcome_unknown":
			return ProviderRequestStatus.OUTCOME_UNKNOWN;
		case "acknowledged":
		case "reconciliation_pending":
			return ProviderRequestStatus.ANSWERED;
		case "not_processing":
			return null;
	}
};

const toProviderRequestEvent = (
	event: PayoutSendEvent,
): ProviderRequestEvent | null => {
	switch (event.type) {
		case "REQUEST":
			return { type: "SEND" };
		case "ACK":
		case "REJECT":
			return { type: "ANSWER" };
		case "RELEASE":
			return { type: "RELEASE" };
		case "OUTCOME_UNKNOWN":
			return { type: "OUTCOME_UNKNOWN" };
		case "FAIL_UNSENT":
			return { type: "EXHAUST" };
		case "PROCESS":
		case "RESULT_NOT_RECEIVED":
			return null;
	}
};

export const canTransitionPayoutSendState = (
	state: PayoutSendState,
	event: PayoutSendEvent,
): boolean => {
	switch (event.type) {
		case "PROCESS":
			return state === "not_processing";
		case "RESULT_NOT_RECEIVED":
			return (
				state === "outcome_unknown" ||
				state === "acknowledged" ||
				state === "reconciliation_pending"
			);
		case "ACK":
		case "REJECT":
			return state === "requested";
		default: {
			const status = toProviderRequestStatus(state);
			const mapped = toProviderRequestEvent(event);
			if (status === null || mapped === null) return false;
			return canTransitionProviderRequest(status, mapped);
		}
	}
};

const nextPayoutSendState = (event: PayoutSendEvent): PayoutSendState => {
	switch (event.type) {
		case "PROCESS":
		case "RELEASE":
			return "unsent";
		case "REQUEST":
			return "requested";
		case "FAIL_UNSENT":
		case "REJECT":
			return "not_processing";
		case "ACK":
			return "acknowledged";
		case "OUTCOME_UNKNOWN":
			return "outcome_unknown";
		case "RESULT_NOT_RECEIVED":
			return "reconciliation_pending";
	}
};

type ProviderRequestPatch = {
	send_status?: ProviderRequestStatus;
	sent_at?: Date | null;
};

const sendStatusPatchForPayoutEvent = (
	state: PayoutSendState,
	event: PayoutSendEvent,
): ProviderRequestPatch => {
	const patch: ProviderRequestPatch = {};
	const current = toProviderRequestStatus(state);
	const mapped = toProviderRequestEvent(event);
	if (
		current !== null &&
		mapped !== null &&
		canTransitionProviderRequest(current, mapped)
	) {
		const next = transitionProviderRequest(current, mapped);
		patch.send_status = next;
		if (next === ProviderRequestStatus.SENT) {
			patch.sent_at = realClock.now();
		} else if (next === ProviderRequestStatus.NOT_SENT) {
			patch.sent_at = null;
		}
	}
	return patch;
};

export const payoutSendState = (
	payout: Pick<
		PayoutRecord,
		"status" | "conversation_id" | "provider_metadata"
	> & { send_status?: ProviderRequestStatus | null },
): PayoutSendState => {
	if (payout.status !== PayoutStatus.PROCESSING) return "not_processing";
	if (!payout.conversation_id) {
		if (payout.send_status === ProviderRequestStatus.OUTCOME_UNKNOWN) {
			return "outcome_unknown";
		}
		if (payout.send_status === ProviderRequestStatus.SENT) {
			return "requested";
		}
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
			if (!canTransitionPayoutSendState(state, event)) return null;
			const data = change(current, nextPayoutSendState(event));
			if (!data) return null;
			return internalAdapter.updatePayout(payoutId, {
				...sendStatusPatchForPayoutEvent(state, event),
				...data,
			});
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
				...readPayoutMetadataObject(current.provider_metadata),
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
				...readPayoutMetadataObject(current.provider_metadata),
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
