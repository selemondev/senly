import {
	canTransitionProviderRequest,
	type ProviderRequestEvent,
	ProviderRequestStatus,
	transitionProviderRequest,
} from "@senly/machines";
import { refundLifecycle } from "@senly/machines/refund/refund.transition.machine";
import { EventsEnum, RefundStatus } from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	paymentErrorForOwner,
	type PaymentErrorRegistry,
} from "@/core/payments/provider-errors";
import { whenSendStateUnreadable } from "@/core/payments/send-state";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import {
	isInitiationOutcomeUnknown,
	outcomeUnknownMetadata,
} from "@/core/providers/daraja/initiation-outcome";
import {
	currentReversalRequest,
	REVERSAL_REQUESTED_AT,
	retiredReversalRequests,
	reversalSendStateFields,
} from "@/core/providers/daraja/reversal-requests";
import { hashProviderPayload } from "@/core/providers/provider-events";
import {
	enqueueRefundResult,
	wakeRefundReceiptLookup,
} from "@/core/queue/queues/jobs";
import { REFUND_CONSUMING_STATUSES, type RefundResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	ProviderMetadata,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { InternalQueues } from "@/core/types/queues.interface";
import { exactInteger } from "@/core/utils/exact-integer";

export const REVERSAL_FAILURE_CONFIRMED_AT = "reversal_failure_confirmed_at_ms";

export const REVERSAL_CLAIMED_BY_ANOTHER_REFUND =
	"reversal_claimed_by_another_refund";

export const DARAJA_REVERSAL_ALREADY_REVERSED = "R000001";

const FAILABLE_REFUND_STATUSES = refundLifecycle.sources({
	type: "REFUND_FAILED",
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

const reconciliationState = (refund: { provider_metadata: unknown }) =>
	reconciliationSchema.safeParse(refund.provider_metadata ?? {}).data
		?.reconciliation ?? undefined;

export const isReconciliationPending = (refund: {
	provider_metadata: unknown;
}) => reconciliationState(refund)?.pending === true;

const exhaustedResultsSchema = z.object({
	exhausted_result_event_ids: z.array(z.string()).catch([]).default([]),
});

export const exhaustedResultEventIds = (refund: {
	provider_metadata: unknown;
}) =>
	exhaustedResultsSchema.safeParse(refund.provider_metadata ?? {}).data
		?.exhausted_result_event_ids ?? [];

const conflictingRefundSchema = z.object({
	conflicting_refund_id: z.string().min(1).optional().catch(undefined),
});

export const conflictingRefundId = (refund: { provider_metadata: unknown }) =>
	conflictingRefundSchema.safeParse(refund.provider_metadata ?? {}).data
		?.conflicting_refund_id;

export const isReversalClaimedByAnotherRefund = (refund: {
	status: string;
	provider_metadata: unknown;
}) =>
	refund.status === RefundStatus.PROCESSING &&
	conflictingRefundId(refund) !== undefined;

export const findRefundsFlaggedAgainst = async (
	internalAdapter: InternalAdapter,
	claimant: RefundResponse,
) =>
	(
		await internalAdapter.findRefundsByPaymentIntent(claimant.payment_intent_id)
	).filter(
		(sibling) =>
			isReversalClaimedByAnotherRefund(sibling) &&
			conflictingRefundId(sibling) === claimant.id,
	);

const claimStateSchema = z.object({
	originator_conversation_id: z.string().min(1).optional().catch(undefined),
	reversal_result_code: z
		.union([z.number(), z.string()])
		.optional()
		.catch(undefined),
	[REVERSAL_FAILURE_CONFIRMED_AT]: z.number().optional().catch(undefined),
});

export const holdsReversalClaim = (sibling: RefundResponse) => {
	const state =
		claimStateSchema.safeParse(sibling.provider_metadata ?? {}).data ?? {};
	return (
		(sibling.status === RefundStatus.PROCESSING ||
			sibling.status === RefundStatus.FAILED) &&
		state.reversal_result_code !== DARAJA_REVERSAL_ALREADY_REVERSED &&
		state[REVERSAL_FAILURE_CONFIRMED_AT] === undefined &&
		(state.originator_conversation_id !== undefined ||
			whenSendStateUnreadable(true, () =>
				isReversalRequestOutstanding(sibling),
			))
	);
};

export const isReversalFailureUnconfirmed = (refund: RefundResponse) =>
	refund.status === RefundStatus.FAILED && holdsReversalClaim(refund);

export const holdsRefundableAmount = (refund: RefundResponse) =>
	REFUND_CONSUMING_STATUSES.includes(refund.status) ||
	isReversalFailureUnconfirmed(refund);

export const sumRefundAmountHeld = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	excludeRefundId?: string,
) =>
	(await internalAdapter.findRefundsByPaymentIntent(paymentIntentId))
		.filter(
			(refund) =>
				(excludeRefundId === undefined ||
					stripPrefix(refund.id) !== stripPrefix(excludeRefundId)) &&
				holdsRefundableAmount(refund),
		)
		.reduce(
			(sum, refund) => exactInteger(sum + exactInteger(refund.amount)),
			0,
		);

const reversalRecheckEventId = (
	flagged: RefundResponse,
	released: RefundResponse,
) =>
	hashProviderPayload({
		provider: flagged.provider,
		kind: "reversal.recheck",
		refund_id: flagged.id,
		refund_attempt: refundProcessingAttempt(flagged),
		released_refund_id: released.id,
		released_refund_attempt: refundProcessingAttempt(released),
	});

export const isReversalRecheckDue = (
	flagged: RefundResponse,
	claimant: RefundResponse,
) =>
	isReversalClaimedByAnotherRefund(flagged) &&
	conflictingRefundId(flagged) === claimant.id &&
	(claimant.status === RefundStatus.FAILED ||
		claimant.status === RefundStatus.CANCELED) &&
	!holdsReversalClaim(claimant) &&
	!exhaustedResultEventIds(flagged).includes(
		reversalRecheckEventId(flagged, claimant),
	);

const storedReversalResultSchema = z.object({
	reversal_result_code: z.union([z.number(), z.string()]),
	reversal_result_desc: z.string(),
	reversal_transaction_id: z.string().nullish(),
	reversal_result_amount: z.number().int().optional().catch(undefined),
});

export const requeueStoredReversalResult = async (
	queues: InternalQueues | undefined,
	flagged: RefundResponse,
	released: RefundResponse,
) => {
	if (!queues) {
		throw new Error(
			`Payment queues are not configured; refund ${flagged.id} cannot have its reversal Result decided again`,
		);
	}
	const stored = storedReversalResultSchema.parse(flagged.provider_metadata);
	const recheck = {
		refund_id: flagged.id,
		released_refund_id: released.id,
		result_code: stored.reversal_result_code,
		result_desc: stored.reversal_result_desc,
		transaction_id: stored.reversal_transaction_id ?? null,
		amount: stored.reversal_result_amount ?? null,
	};
	await enqueueRefundResult(queues, {
		refund_id: flagged.id,
		provider: flagged.provider,
		provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
		provider_event_id: reversalRecheckEventId(flagged, released),
		provider_event_payload_hash: hashProviderPayload(recheck),
		result_code: stored.reversal_result_code,
		result_description: stored.reversal_result_desc,
		provider_transaction_id: stored.reversal_transaction_id ?? undefined,
		reversed_amount: stored.reversal_result_amount,
	});
};

const sendState = reversalSendStateFields;

const isReversalRequestOutstanding = (refund: {
	provider_metadata: unknown;
}) => {
	const state = sendState(refund);
	return (
		state[REVERSAL_REQUESTED_AT] !== undefined ||
		isInitiationOutcomeUnknown(refund.provider_metadata)
	);
};

const unconfirmedErrorSchema = z.object({
	code: z.literal("reversal_unconfirmed"),
});

export type RefundReversalState =
	| "not_processing"
	| "unsent"
	| "awaiting_receipt"
	| "requested"
	| "outcome_unknown"
	| "unconfirmed"
	| "acknowledged"
	| "reconciliation_pending"
	| "claimed_by_another_refund";

export type RefundReversalEvent =
	| { type: "PROCESS" }
	| { type: "WAIT_FOR_RECEIPT" }
	| { type: "REQUEST" }
	| { type: "FAIL_UNSENT" }
	| { type: "ACK" }
	| { type: "REJECT" }
	| { type: "RELEASE" }
	| { type: "OUTCOME_UNKNOWN" }
	| { type: "FLAG_UNCONFIRMED" }
	| { type: "RESULT_NOT_RECEIVED" };

const toProviderRequestStatus = (
	state: RefundReversalState,
): ProviderRequestStatus | null => {
	switch (state) {
		case "unsent":
		case "awaiting_receipt":
			return ProviderRequestStatus.NOT_SENT;
		case "requested":
			return ProviderRequestStatus.SENT;
		case "outcome_unknown":
		case "unconfirmed":
			return ProviderRequestStatus.OUTCOME_UNKNOWN;
		case "acknowledged":
		case "reconciliation_pending":
		case "claimed_by_another_refund":
			return ProviderRequestStatus.ANSWERED;
		case "not_processing":
			return null;
	}
};

const toProviderRequestEvent = (
	event: RefundReversalEvent,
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
		case "WAIT_FOR_RECEIPT":
		case "FLAG_UNCONFIRMED":
		case "RESULT_NOT_RECEIVED":
			return null;
	}
};

export const canTransitionRefundReversalState = (
	state: RefundReversalState,
	event: RefundReversalEvent,
): boolean => {
	switch (event.type) {
		case "PROCESS":
			return state === "not_processing";
		case "WAIT_FOR_RECEIPT":
			return state === "unsent" || state === "awaiting_receipt";
		case "FLAG_UNCONFIRMED":
			return state === "requested" || state === "outcome_unknown";
		case "RESULT_NOT_RECEIVED":
			return (
				state === "acknowledged" ||
				state === "reconciliation_pending" ||
				state === "claimed_by_another_refund"
			);
		case "RELEASE":
			return state === "requested" || state === "unconfirmed";
		default: {
			const status = toProviderRequestStatus(state);
			const mapped = toProviderRequestEvent(event);
			if (status === null || mapped === null) return false;
			return canTransitionProviderRequest(status, mapped);
		}
	}
};

const nextRefundReversalState = (
	state: RefundReversalState,
	event: RefundReversalEvent,
): RefundReversalState => {
	switch (event.type) {
		case "PROCESS":
		case "RELEASE":
			return "unsent";
		case "WAIT_FOR_RECEIPT":
			return "awaiting_receipt";
		case "REQUEST":
			return "requested";
		case "FAIL_UNSENT":
		case "REJECT":
			return "not_processing";
		case "ACK":
			return state === "unconfirmed"
				? "reconciliation_pending"
				: "acknowledged";
		case "OUTCOME_UNKNOWN":
			return "outcome_unknown";
		case "FLAG_UNCONFIRMED":
			return "unconfirmed";
		case "RESULT_NOT_RECEIVED":
			return state === "claimed_by_another_refund"
				? "claimed_by_another_refund"
				: "reconciliation_pending";
	}
};

type ProviderRequestPatch = {
	send_status?: ProviderRequestStatus;
	sent_at?: Date | null;
};

const sendStatusPatchForReversalEvent = (
	state: RefundReversalState,
	event: RefundReversalEvent,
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
		return patch;
	}
	if (event.type === "RELEASE" && state === "unconfirmed") {
		patch.send_status = ProviderRequestStatus.NOT_SENT;
		patch.sent_at = null;
	}
	return patch;
};

export const reversalSendState = (
	refund: Pick<
		RefundResponse,
		"status" | "provider_reference" | "provider_metadata" | "last_error"
	>,
): RefundReversalState => {
	if (refund.status !== RefundStatus.PROCESSING) return "not_processing";
	if (!refund.provider_reference) {
		if (!isReversalRequestOutstanding(refund)) {
			return sendState(refund).awaiting_receipt === true
				? "awaiting_receipt"
				: "unsent";
		}
		if (unconfirmedErrorSchema.safeParse(refund.last_error).success) {
			return "unconfirmed";
		}
		return isInitiationOutcomeUnknown(refund.provider_metadata)
			? "outcome_unknown"
			: "requested";
	}
	if (conflictingRefundId(refund) !== undefined) {
		return "claimed_by_another_refund";
	}
	return isReconciliationPending(refund)
		? "reconciliation_pending"
		: "acknowledged";
};

export const isAwaitingReceipt = (refund: RefundResponse) =>
	reversalSendState(refund) === "awaiting_receipt";

export const isRefundUnsent = (refund: RefundResponse) =>
	reversalSendState(refund) === "unsent";

export const AWAITING_RECEIPT_SINCE = "awaiting_receipt_since_ms";

const RECEIPT_WAIT_LIMIT_MS = 48 * 60 * 60_000;

const awaitingReceiptSinceSchema = z.object({
	[AWAITING_RECEIPT_SINCE]: z.number().int().optional().catch(undefined),
});

export const awaitingReceiptSince = (refund: { provider_metadata: unknown }) =>
	awaitingReceiptSinceSchema.safeParse(refund.provider_metadata ?? {}).data?.[
		AWAITING_RECEIPT_SINCE
	];

export const isReceiptWaitOver = (
	refund: { provider_metadata: unknown },
	at: Date,
) => {
	const since = awaitingReceiptSince(refund);
	return since !== undefined && at.getTime() - since >= RECEIPT_WAIT_LIMIT_MS;
};

type RefundChange = Parameters<InternalAdapter["updateRefund"]>[1];

export const changeReversalUnderLock = (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
	event: RefundReversalEvent,
	change: (
		current: RefundResponse,
		next: RefundReversalState,
	) => RefundChange | null,
	attempt?: number,
) =>
	runWithTransaction(
		adapter,
		async () => {
			const current = await internalAdapter.lockRefund(refundId);
			if (
				!current ||
				(attempt !== undefined && refundProcessingAttempt(current) !== attempt)
			) {
				return null;
			}
			const state = reversalSendState(current);
			if (!canTransitionRefundReversalState(state, event)) return null;
			const data = change(current, nextRefundReversalState(state, event));
			if (!data) return null;
			return internalAdapter.updateRefund(refundId, {
				...sendStatusPatchForReversalEvent(state, event),
				...data,
			});
		},
		{ requireTransaction: true },
	);

export const REFUND_STATUS_STALE_AFTER_MS = 30 * 60_000;

export const isRefundStatusCheckDue = (refund: RefundResponse) =>
	refund.status === RefundStatus.PROCESSING &&
	Boolean(refund.provider_reference) &&
	conflictingRefundId(refund) === undefined &&
	reconciliationState(refund) === undefined;

export const refundProcessingAttempt = (refund: {
	provider_metadata: unknown;
}) => sendState(refund).processing_attempt ?? 1;

const receiptLookupSchema = z.object({
	receipt_lookup_attempts: z.number().int().positive().catch(1).default(1),
});

export const refundReceiptLookupAttempt = (refund: {
	provider_metadata: unknown;
}) =>
	receiptLookupSchema.safeParse(refund.provider_metadata ?? {}).data
		?.receipt_lookup_attempts ?? 1;

export const wakeRefundsAwaitingReceipt = async (
	context: Pick<
		PaymentContext,
		"internalAdapter" | "internalQueues" | "logger"
	>,
	paymentIntentId: string,
) => {
	const queues = context.internalQueues;
	if (!queues) return;
	try {
		const refunds =
			await context.internalAdapter.findRefundsByPaymentIntent(paymentIntentId);
		const outcomes = await Promise.allSettled(
			refunds.filter(isAwaitingReceipt).map((refund) =>
				wakeRefundReceiptLookup(
					queues,
					{
						refund_id: refund.id,
						provider: refund.provider,
						provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					},
					refundReceiptLookupAttempt(refund),
				),
			),
		);
		for (const outcome of outcomes) {
			if (outcome.status === "rejected") throw outcome.reason;
		}
	} catch (error) {
		context.logger.warn(
			"Could not start a refund that was waiting for this receipt. Its 15-minute retry still runs",
			{
				payment: { paymentIntentId },
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
			},
		);
	}
};

export const nextProcessingAttempt = (refund: RefundResponse) => {
	const stored = sendState(refund).processing_attempt;
	if (stored !== undefined) return stored + 1;
	return refund.status === RefundStatus.FAILED ? 2 : 1;
};

const ATTEMPT_STATE_KEYS = new Set([
	REVERSAL_REQUESTED_AT,
	REVERSAL_FAILURE_CONFIRMED_AT,
	"awaiting_receipt",
	AWAITING_RECEIPT_SINCE,
	"originator_conversation_id",
	"conversation_id",
	"reversal_ack",
	"reversal_amount",
	"initiation_outcome",
	"resolution",
	"reconciliation",
	"conflicting_refund_id",
	"exhausted_result_event_ids",
	"reversal_result",
	"reversal_result_code",
	"reversal_result_desc",
	"reversal_transaction_id",
	"reversal_result_amount",
	"provider_callback_id",
]);

const providerMetadataObjectSchema = z.looseObject({});

const readProviderMetadataObject = (metadata: unknown) => {
	const parsed = providerMetadataObjectSchema.safeParse(metadata);
	return parsed.success ? parsed.data : {};
};

export const newAttemptMetadata = (
	refund: { provider_metadata: unknown },
	attempt: number,
) => {
	const retiring = currentReversalRequest(refund);
	const metadata = Object.fromEntries(
		Object.entries(readProviderMetadataObject(refund.provider_metadata)).filter(
			([key]) => !ATTEMPT_STATE_KEYS.has(key),
		),
	);
	if (retiring) {
		metadata.retired_reversal_requests = [
			...retiredReversalRequests(refund),
			retiring,
		];
	}
	metadata.processing_attempt = attempt;
	return metadata;
};

export const previousAttemptMetadata = (
	refund: { provider_metadata: unknown },
	attempt: number,
) => ({
	...readProviderMetadataObject(refund.provider_metadata),
	processing_attempt: attempt,
});

export const reversalRequestMetadata = (refund: RefundResponse, at: Date) => ({
	...readProviderMetadataObject(refund.provider_metadata),
	awaiting_receipt: undefined,
	[AWAITING_RECEIPT_SINCE]: undefined,
	[REVERSAL_REQUESTED_AT]: at.getTime(),
	reversal_attempts: (sendState(refund).reversal_attempts ?? 0) + 1,
});

export const releaseReversalMetadata = (refund: RefundResponse) => ({
	...readProviderMetadataObject(refund.provider_metadata),
	[REVERSAL_REQUESTED_AT]: undefined,
});

export const recordUnknownReversal = (
	registry: PaymentErrorRegistry,
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
	mode: "sent" | "recover",
) =>
	runWithTransaction(
		adapter,
		async () => {
			const current = await internalAdapter.lockRefund(refundId);
			if (
				!current ||
				current.status !== RefundStatus.PROCESSING ||
				current.provider_reference
			)
				return null;
			const state = reversalSendState(current);
			const missing = state === "unsent" || state === "awaiting_receipt";
			if (!missing && (mode === "recover" || state !== "requested"))
				return null;
			const sent = await internalAdapter.findRefundSendState(refundId);
			if (
				!sent?.sent_at ||
				sent.send_status === ProviderRequestStatus.NOT_SENT ||
				(mode === "sent" && sent.send_status !== ProviderRequestStatus.SENT)
			)
				return null;
			return internalAdapter.updateRefund(refundId, {
				...(sent.send_status === ProviderRequestStatus.SENT && {
					send_status: transitionProviderRequest(sent.send_status, {
						type: "OUTCOME_UNKNOWN",
					}),
				}),
				last_error: paymentErrorForOwner(
					registry,
					{ provider: current.provider },
					"reversal_outcome_unknown",
					realClock.now(),
				),
				provider_metadata: {
					...(missing
						? reversalRequestMetadata(current, sent.sent_at)
						: readProviderMetadataObject(current.provider_metadata)),
					...outcomeUnknownMetadata,
				},
			});
		},
		{ requireTransaction: true },
	);

export const claimReversalRequest = (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
) =>
	changeReversalUnderLock(
		adapter,
		internalAdapter,
		refundId,
		{ type: "REQUEST" },
		(current) => ({
			provider_metadata: reversalRequestMetadata(current, realClock.now()),
		}),
	);

export const failUnsentRefund = (
	registry: PaymentErrorRegistry,
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
	options: {
		provider_reference: string | null;
		provider_metadata: ProviderMetadata;
		apiVersion: string;
		requestId?: string;
	},
) =>
	atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const current = await internalAdapter.lockRefund(refundId);
			if (!current || !isRefundUnsent(current)) return null;
			const lastError = paymentErrorForOwner(
				registry,
				{ provider: current.provider },
				"refund_initiation_failed",
				realClock.now(),
			);
			const refund = await internalAdapter.updateRefundStatusIfCurrent(
				refundId,
				FAILABLE_REFUND_STATUSES,
				{
					status: RefundStatus.FAILED,
					send_status: ProviderRequestStatus.EXHAUSTED,
					failed_at: now(),
					last_error: lastError,
					provider_reference: options.provider_reference,
					provider_metadata: options.provider_metadata,
				},
			);
			return refund ? { refund, lastError } : null;
		},
		event: (failed) =>
			failed
				? {
						type: EventsEnum.REFUND_FAILED,
						data: { refund: failed.refund, error: failed.lastError },
						object_type: "refund",
						object_id: refundId,
						api_version: options.apiVersion,
						request_id: options.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_FAILED,
							`${refundId}:failed`,
						),
					}
				: null,
	});

export const markReversalResultNotReceived = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refundId: string,
	statusQueried: boolean,
) =>
	(await changeReversalUnderLock(
		adapter,
		internalAdapter,
		refundId,
		{ type: "RESULT_NOT_RECEIVED" },
		(current) => ({
			provider_metadata: {
				...readProviderMetadataObject(current.provider_metadata),
				reconciliation: {
					...reconciliationState(current),
					reason:
						reconciliationState(current)?.reason ??
						"reversal_result_not_received",
					pending: true,
					last_reconcile_attempt_at_ms: realClock.now().getTime(),
					status_query_initiated: statusQueried,
				},
			},
		}),
	)) !== null;

export const hasUnreadableReversalState = (refund: {
	provider_metadata: unknown;
}) =>
	whenSendStateUnreadable(true, () => {
		reversalSendStateFields(refund);
		return false;
	});

export const holdRefundSendState = async (
	context: Pick<PaymentContext, "logger" | "paymentRegistry">,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	refundId: string,
) => {
	const held = await runWithTransaction(
		adapter,
		async () => {
			const refund = await internalAdapter.lockRefund(refundId);
			if (
				!refund ||
				refund.status !== RefundStatus.PROCESSING ||
				refund.last_error?.code === "send_state_unreadable"
			) {
				return null;
			}
			return internalAdapter.updateRefund(refundId, {
				last_error: paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: refund.provider },
					"send_state_unreadable",
					realClock.now(),
				),
			});
		},
		{ requireTransaction: true },
	);
	if (held) {
		context.logger.error(
			"The reversal send state in provider_metadata is unreadable. Senly held the refund and sent no reversal request",
			{ refund: { refundId } },
		);
	}
	return held !== null;
};

export const REVERSAL_UNCONFIRMED_AFTER_MS = 24 * 60 * 60_000;

const FLAG_UNCONFIRMED: RefundReversalEvent = { type: "FLAG_UNCONFIRMED" };

const isUnconfirmedReversal = (refund: RefundResponse, nowMs: number) => {
	const requestedAt =
		sendState(refund)[REVERSAL_REQUESTED_AT] ?? refund.created_at * 1000;
	return (
		canTransitionRefundReversalState(
			reversalSendState(refund),
			FLAG_UNCONFIRMED,
		) && nowMs - requestedAt >= REVERSAL_UNCONFIRMED_AFTER_MS
	);
};

export const flagUnconfirmedReversal = async (
	registry: PaymentErrorRegistry,
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	refund: RefundResponse,
	nowMs: number,
) => {
	if (!isUnconfirmedReversal(refund, nowMs)) {
		return false;
	}
	return (
		(await changeReversalUnderLock(
			adapter,
			internalAdapter,
			refund.id,
			FLAG_UNCONFIRMED,
			(current) =>
				isUnconfirmedReversal(current, nowMs)
					? {
							last_error: paymentErrorForOwner(
								registry,
								{ provider: current.provider },
								"reversal_unconfirmed",
								new Date(nowMs),
							),
							provider_metadata: {
								...readProviderMetadataObject(current.provider_metadata),
								reconciliation: {
									pending: true,
									reason: "reversal_reference_missing",
									flagged_at_ms: nowMs,
								},
							},
						}
					: null,
		)) !== null
	);
};
