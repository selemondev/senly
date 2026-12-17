import { ApiError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { ProviderRequestStatus } from "@senly/machines";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import { transitionRefund } from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	ProviderCallbackOutcome,
	RefundStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import {
	announceRevokedGrant,
	revokeBenefitsForRefundedPayment,
} from "@/core/benefits/grant-service";
import { lateCheckoutCreditTotal } from "@/core/checkout/late-payment-credit";
import {
	isBreakerRefusal,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { attemptProviderMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { recordCallbackOutcome } from "@/core/payments/inbound/callback-log";
import {
	providerAmountStep,
	stepUnitsToMinorUnits,
} from "@/core/payments/money-scale";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import {
	paymentErrorForOwner,
	type PaymentErrorRegistry,
	providerResultError,
} from "@/core/payments/provider-errors";
import {
	reversalAckFields,
	reversalResultFields,
} from "@/core/payments/provider-metadata";
import { receiptWait } from "@/core/payments/receipt-wait";
import {
	heldRefundBalance,
	reclaimRefundBalance,
} from "@/core/payments/refund-balance";
import {
	postSettledRefund,
	resolveReversalShillings,
} from "@/core/payments/refund-ledger";
import {
	canTransitionRefundReversalState,
	changeReversalUnderLock,
	claimReversalRequest,
	DARAJA_REVERSAL_ALREADY_REVERSED,
	findRefundsFlaggedAgainst,
	exhaustedResultEventIds,
	holdRefundSendState,
	holdsReversalClaim,
	isReversalClaimedByAnotherRefund,
	isReversalFailureUnconfirmed,
	REVERSAL_CLAIMED_BY_ANOTHER_REFUND,
	REVERSAL_FAILURE_CONFIRMED_AT,
	type RefundReversalEvent,
	refundProcessingAttempt,
	requeueStoredReversalResult,
	reversalSendState,
	sumRefundAmountHeld,
} from "@/core/payments/refund-reversal-claim";
import {
	resolveReversalTransactionId,
	stkReceiptNumber,
} from "@/core/payments/stk-receipt";
import { verifyStkReceipt } from "@/core/payments/stk-receipt-verification";
import { isDarajaAdapter } from "@/core/providers/daraja";
import {
	classifyProviderInitiationFailure,
	outcomeUnknownMetadata,
} from "@/core/providers/daraja/initiation-outcome";
import { mapDarajaTransactionStatus } from "@/core/providers/daraja/process";
import {
	REVERSAL_REQUESTED_AT,
	unverifiedStkReceipt,
} from "@/core/providers/daraja/reversal-requests";
import type { ReversalResponse } from "@/core/providers/daraja/types";
import {
	hashProviderPayload,
	serializeProviderPayload,
} from "@/core/providers/provider-events";
import { withDuplicateWorkGuard } from "@/core/redis";
import type { EventResponse, RefundResponse } from "@/core/schemas";
import {
	computeRefundableAmount,
	REFUND_CONSUMING_STATUSES,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	TestClockRef,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	RefundInitiationJobData,
	RefundResultJobData,
} from "@/core/types/queues.interface";
import type { JsonValue } from "@/core/utils/metadata";
import { getCurrentUnixTimestamp } from "@/core/utils/time";
import type { ApiVersion } from "@/core/utils/version";
import { DEFAULT_VERSION } from "@/core/utils/version";

import {
	enqueueRefundCheckJob,
	enqueueRefundSendJob,
	wakeRefundReceiptLookup,
} from "../queues/jobs";
import {
	type DarajaAdapterResolver,
	callDarajaThroughBreaker,
	holdOnUnreadableSendState,
	resolveRowDarajaAdapter,
	storedProviderPayload,
} from "./provider-calls";
import {
	getWorkerApiEventMeta,
	getWorkerAuditMetadata,
	REFUND_FAILED_SOURCES,
	runOnRowClock,
	runWorkerPostCommitEffects,
} from "./shared";

const STK_RECEIPT_RETRY_DELAY_MS = 15 * 60_000;

const providerMetadataSchema = z
	.record(z.string(), z.unknown())
	.nullish()
	.transform((metadata) => metadata ?? {});

const receiptLookupSchema = z.object({
	receipt_lookup_attempts: z.number().catch(0),
	receipt_verification_started_at: z.number().nullable().catch(null),
});

type ProviderMetadataValue =
	| JsonValue
	| undefined
	| { [key: string]: ProviderMetadataValue };

type ProviderMetadataPatch = Record<string, ProviderMetadataValue>;

type ClaimedReversalChange = {
	provider_reference?: string;
	last_error?: PaymentError;
	provider_metadata: ProviderMetadataPatch;
};

type SucceededRefundFields = {
	succeeded_at: Date;
	failed_at: null;
	last_error: null;
	provider_reference?: string;
};

const succeededRefundFields = (
	providerReference: string | undefined,
): SucceededRefundFields => {
	const fields: SucceededRefundFields = {
		succeeded_at: now(),
		failed_at: null,
		last_error: null,
	};
	if (providerReference) fields.provider_reference = providerReference;
	return fields;
};

const emitRefundLifecycle = async <TResource extends Record<string, unknown>>(
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	change: {
		result: TResource;
		event: {
			id: string;
			type: string;
			object_type: string | null;
			object_id: string | null;
			api_version: string | null;
			request_id?: string | null;
		} | null;
	},
	options: {
		scope: string;
		runtimeType: string;
		action: string;
		objectId: string;
		outcome?: "succeeded" | "failed";
		error?: { name: string; message: string; code: string; statusCode: number };
		before?: TResource;
	},
) => {
	await runWorkerPostCommitEffects(
		context,
		change.event,
		options.scope,
		async () => {
			emitEvent(context, {
				type: options.runtimeType,
				data: buildEventData({
					domain: "refund",
					action: options.action,
					outcome: options.outcome ?? "succeeded",
					resource: change.result,
					apiEvent: getWorkerApiEventMeta(change.event),
					error: options.error ?? null,
				}),
			});

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "refund",
				object_id: options.objectId,
				changes: options.before
					? { before: options.before, after: change.result }
					: { after: change.result },
				api_version: change.event?.api_version ?? DEFAULT_VERSION,
				...getWorkerAuditMetadata(change.event?.request_id),
			});
		},
	);
};

export const markRefundInitiationFailed = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	refund: {
		id: string;
		payment_intent_id: string;
	},
	lastError: PaymentError,
	event: RefundReversalEvent,
	extraMetadata?: ProviderMetadataPatch,
) => {
	const change = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await internalAdapter.lockPaymentIntent(refund.payment_intent_id);
			const current = await internalAdapter.lockRefund(refund.id);
			if (
				!current ||
				!canTransitionRefundReversalState(reversalSendState(current), event)
			) {
				return null;
			}
			const failed = await internalAdapter.updateRefundStatusIfCurrent(
				refund.id,
				REFUND_FAILED_SOURCES,
				{
					status: RefundStatus.FAILED,
					send_status:
						event.type === "REJECT"
							? ProviderRequestStatus.ANSWERED
							: ProviderRequestStatus.EXHAUSTED,
					failed_at: now(),
					last_error: lastError,
					provider_metadata: {
						...providerMetadataSchema.parse(current.provider_metadata),
						...extraMetadata,
					},
				},
			);
			return failed
				? {
						refund: failed,
						flaggedRefunds: await findRefundsFlaggedAgainst(
							internalAdapter,
							failed,
						),
					}
				: null;
		},
		event: (result) =>
			result
				? {
						type: EventsEnum.REFUND_FAILED,
						data: {
							refund: result.refund,
							error: lastError,
						},
						object_type: "refund",
						object_id: refund.id,
						api_version: apiVersion,
						request_id: `refund:${refund.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.REFUND_FAILED,
							`${refund.id}:failed`,
						),
					}
				: null,
	});

	if (!change.result) return;
	const failedRefund = change.result.refund;

	await emitRefundLifecycle(
		context,
		internalAdapter,
		{ result: failedRefund, event: change.event },
		{
			scope: "refund.failed",
			runtimeType: "refund.failed",
			action: "failed",
			objectId: refund.id,
			outcome: "failed",
			error: {
				name: "ProviderError",
				message: lastError.message,
				code: lastError.code,
				statusCode: 402,
			},
		},
	);

	for (const flagged of change.result.flaggedRefunds) {
		await runWorkerPostCommitEffects(context, null, "refund.recheck", () =>
			requeueStoredReversalResult(
				context.internalQueues,
				flagged,
				failedRefund,
			),
		);
	}
};

export const handleRefundInitiation = async (
	data: RefundInitiationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
) => {
	const refund = await internalAdapter.findRefundById(data.refund_id);
	if (!refund) {
		throw new Error(`Refund ${data.refund_id} not found`);
	}
	return holdOnUnreadableSendState(
		() =>
			runOnRowClock(internalAdapter, refund.test_clock_id, () =>
				reverseRefund(
					data,
					context,
					internalAdapter,
					adapter,
					apiVersion,
					breakers,
					darajaAdapterFor,
					refund,
				),
			),
		() => holdRefundSendState(context, internalAdapter, adapter, refund.id),
	);
};

const reverseRefund = async (
	data: RefundInitiationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
	refund: RefundResponse & TestClockRef,
) => {
	if (refund.status !== RefundStatus.PROCESSING) {
		return;
	}

	const paymentIntent = await internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	const paymentIntentState = paymentIntent
		? await readIntentProviderState(internalAdapter, paymentIntent.id)
		: null;
	if (!paymentIntent || !paymentIntentState?.provider_transaction_id) {
		await markRefundInitiationFailed(
			context,
			internalAdapter,
			adapter,
			apiVersion,
			refund,
			paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: refund.provider },
				"reversal_missing_transaction",
				realClock.now(),
			),
			{ type: "FAIL_UNSENT" },
		);
		return;
	}

	const consumedByOthers =
		(await sumRefundAmountHeld(
			internalAdapter,
			refund.payment_intent_id,
			refund.id,
		)) + (await lateCheckoutCreditTotal(adapter, paymentIntent));
	const reversalStep = providerAmountStep(
		context.paymentRegistry?.router(),
		refund.provider,
		refund.currency ?? paymentIntent.currency,
	);
	const reversalShillings = await resolveReversalShillings(
		refund,
		paymentIntent.amount,
		internalAdapter,
		reversalStep,
	);
	if (
		refund.amount >
			computeRefundableAmount(paymentIntent.amount, consumedByOthers) ||
		reversalShillings <= 0
	) {
		await markRefundInitiationFailed(
			context,
			internalAdapter,
			adapter,
			apiVersion,
			refund,
			paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: refund.provider },
				"refund_exceeds_refundable",
				realClock.now(),
			),
			{ type: "FAIL_UNSENT" },
		);
		return;
	}

	const providerTransactionId = await resolveReversalTransactionId(
		{
			internalAdapter,
			internalQueues: context.internalQueues,
			logger: context.logger,
		},
		adapter,
		paymentIntent,
		{ apiVersion },
	);
	if (!providerTransactionId) {
		const nowSeconds = getCurrentUnixTimestamp();
		const unverified = unverifiedStkReceipt(
			paymentIntentState.provider_metadata,
		);
		const wait = receiptWait({
			paidAt: paymentIntent.completed_at ?? paymentIntent.created_at,
			keptReceipt: unverified !== null,
			checkStartedAt: receiptLookupSchema.parse(
				providerMetadataSchema.parse(refund.provider_metadata),
			).receipt_verification_started_at,
			now: nowSeconds,
		});
		const checkNow = wait.startCheck ? unverified : null;
		if (wait.expired) {
			await markRefundInitiationFailed(
				context,
				internalAdapter,
				adapter,
				apiVersion,
				refund,
				paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: refund.provider },
					"reversal_receipt_not_found",
					realClock.now(),
				),
				{ type: "FAIL_UNSENT" },
			);
			return;
		}
		if (!context.internalQueues) {
			throw new Error(
				`Payment queues are not configured; refund ${refund.id} cannot wait for its M-PESA receipt`,
			);
		}
		if (checkNow) {
			await verifyStkReceipt(
				{
					internalAdapter,
					queues: context.internalQueues,
					redis: context.options.redis,
					client: (
						await resolveRowDarajaAdapter(
							darajaAdapterFor,
							refund.test_clock_id ?? null,
						)
					).directClient,
					logger: context.logger,
				},
				{ callback: checkNow, attempt: 0 },
			);
		}
		let lookupAttempt = 0;
		const waiting = await changeReversalUnderLock(
			adapter,
			internalAdapter,
			refund.id,
			{ type: "WAIT_FOR_RECEIPT" },
			(current) => {
				const currentMetadata = providerMetadataSchema.parse(
					current.provider_metadata,
				);
				const lookup = receiptLookupSchema.parse(currentMetadata);
				lookupAttempt = lookup.receipt_lookup_attempts + 1;
				return {
					provider_metadata: {
						...currentMetadata,
						awaiting_receipt: true,
						receipt_lookup_attempts: lookupAttempt,
						receipt_verification_started_at: checkNow
							? nowSeconds
							: lookup.receipt_verification_started_at,
					},
				};
			},
		);
		if (!waiting) return;
		await enqueueRefundSendJob(
			context.internalQueues,
			{ refund_id: refund.id },
			{ delay: STK_RECEIPT_RETRY_DELAY_MS },
		);
		const rereadAttempt = (
			await internalAdapter.findLatestPaymentAttempts([paymentIntent.id])
		).get(paymentIntent.id);
		if (
			stkReceiptNumber({
				provider_metadata: attemptProviderMetadata(rereadAttempt),
			})
		) {
			await wakeRefundReceiptLookup(
				context.internalQueues,
				data,
				lookupAttempt,
			);
		}
		return;
	}

	const clockedDaraja =
		refund.test_clock_id && refund.provider === "DARAJA"
			? await resolveRowDarajaAdapter(darajaAdapterFor, refund.test_clock_id)
			: null;
	const claimed = await claimReversalRequest(
		adapter,
		internalAdapter,
		refund.id,
	);
	if (!claimed) {
		return;
	}
	const claimedAttempt = refundProcessingAttempt(claimed);
	const mergeClaimed = (
		event: RefundReversalEvent,
		change: ClaimedReversalChange,
	) =>
		changeReversalUnderLock(
			adapter,
			internalAdapter,
			data.refund_id,
			event,
			(current) => ({
				...change,
				provider_metadata: {
					...providerMetadataSchema.parse(current.provider_metadata),
					...change.provider_metadata,
				},
			}),
			claimedAttempt,
		);

	let ack: ReversalResponse;
	try {
		const live = clockedDaraja
			? null
			: context.paymentRegistry.adapter(refund.provider);
		const darajaAdapter =
			clockedDaraja ?? (live && isDarajaAdapter(live) ? live : null);
		if (!darajaAdapter) {
			throw new ApiError(
				`Provider ${refund.provider} does not support refund.start`,
				"PAYMENT_CAPABILITY_UNSUPPORTED",
				400,
			);
		}

		ack = await callDarajaThroughBreaker(
			breakers,
			refund.test_clock_id,
			"refund.start",
			(signal) =>
				darajaAdapter.directClient.reversalRequest(
					{
						transaction_id: providerTransactionId,
						amount: stepUnitsToMinorUnits(reversalShillings, reversalStep),
						remarks: refund.description ?? undefined,
					},
					{ signal },
				),
		);
	} catch (err) {
		if (isBreakerRefusal(err)) {
			await mergeClaimed(
				{ type: "RELEASE" },
				{ provider_metadata: { [REVERSAL_REQUESTED_AT]: undefined } },
			);
			throw err;
		}
		if (
			classifyProviderInitiationFailure(err).kind ===
			"ambiguous_transport_failure"
		) {
			await mergeClaimed(
				{ type: "OUTCOME_UNKNOWN" },
				{
					last_error: paymentErrorForOwner(
						context.paymentRegistry,
						{ provider: refund.provider },
						"reversal_outcome_unknown",
						realClock.now(),
					),
					provider_metadata: outcomeUnknownMetadata,
				},
			);
			return;
		}

		await mergeClaimed(
			{ type: "RELEASE" },
			{
				last_error: paymentErrorFromCause(
					context,
					{ provider: refund.provider },
					err,
					realClock.now(),
					"refund_initiation_failed",
				),
				provider_metadata: { [REVERSAL_REQUESTED_AT]: undefined },
			},
		);
		throw err;
	}

	if (ack.ResponseCode !== "0") {
		await markRefundInitiationFailed(
			context,
			internalAdapter,
			adapter,
			apiVersion,
			claimed,
			paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: claimed.provider },
				"reversal_not_accepted",
				realClock.now(),
				ack.ResponseCode,
			),
			{ type: "REJECT" },
			{
				reversal_ack: reversalAckFields(ack),
				[REVERSAL_REQUESTED_AT]: undefined,
			},
		);
		return;
	}

	const ackChange: ClaimedReversalChange = {
		provider_metadata: {
			awaiting_receipt: undefined,
			originator_conversation_id: ack.OriginatorConversationID ?? null,
			conversation_id: ack.ConversationID ?? null,
			reversal_ack: reversalAckFields(ack),
			reversal_amount: stepUnitsToMinorUnits(reversalShillings, reversalStep),
		},
	};
	if (ack.OriginatorConversationID) {
		ackChange.provider_reference = ack.OriginatorConversationID;
	}
	await mergeClaimed({ type: "ACK" }, ackChange);
};

export const markRefundInitiationExhausted = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	refundId: string,
	cause: unknown,
) => {
	const marked = await changeReversalUnderLock(
		adapter,
		internalAdapter,
		refundId,
		{ type: "OUTCOME_UNKNOWN" },
		(current) => ({
			last_error: paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: current.provider },
				"reversal_outcome_unknown",
				realClock.now(),
			),
			provider_metadata: {
				...providerMetadataSchema.parse(current.provider_metadata),
				...outcomeUnknownMetadata,
			},
		}),
	);
	if (marked) return;
	const refund = await internalAdapter.findRefundById(refundId);
	if (!refund) return;
	await markRefundInitiationFailed(
		context,
		internalAdapter,
		adapter,
		apiVersion,
		refund,
		paymentErrorFromCause(
			context,
			{ provider: refund.provider },
			cause,
			realClock.now(),
			"refund_initiation_failed",
		),
		{ type: "FAIL_UNSENT" },
	);
};

export const markRefundResultExhausted = (
	registry: PaymentErrorRegistry,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	refundId: string,
	providerEventId: string,
) =>
	runWithTransaction(adapter, async () => {
		const refund = await internalAdapter.lockRefund(refundId);
		if (!refund || refund.status !== RefundStatus.PROCESSING) return;
		const flaggedAt = realClock.now();
		const exhausted = exhaustedResultEventIds(refund);
		await internalAdapter.updateRefund(refundId, {
			last_error: paymentErrorForOwner(
				registry,
				{ provider: refund.provider },
				"reversal_result_unapplied",
				flaggedAt,
			),
			provider_metadata: {
				...providerMetadataSchema.parse(refund.provider_metadata),
				exhausted_result_event_ids: exhausted.includes(providerEventId)
					? exhausted
					: [...exhausted, providerEventId],
				reconciliation: {
					pending: true,
					reason: "reversal_result_unapplied",
					flagged_at_ms: flaggedAt.getTime(),
				},
			},
		});
	});

const reversalStateSchema = z.object({
	conflicting_refund_id: z.string().optional().catch(undefined),
	reversal_result_code: z
		.union([z.number(), z.string()])
		.optional()
		.catch(undefined),
	reconciliation: z.looseObject({}).optional().catch(undefined),
	reversal_amount: z.number().int().optional().catch(undefined),
});

const reversalState = (refund: RefundResponse) =>
	reversalStateSchema.safeParse(refund.provider_metadata ?? {}).data ?? {};

type ReversalClaim =
	| { kind: "settle" }
	| { kind: "fail" }
	| { kind: "flag"; claimant: RefundResponse };

type UnappliedReversalResult =
	| {
			code: "reversal_late_success";
			reason:
				| "reversal_succeeded_after_cancel"
				| "reversal_succeeded_on_two_attempts";
	  }
	| { code: "reversal_amount_mismatch"; reason: "reversal_amount_mismatch" };

const settledByRequestSchema = z.object({
	settled_by_originator_conversation_id: z.string().min(1),
});

const settledByRequest = (refund: RefundResponse) =>
	settledByRequestSchema.safeParse(refund.provider_metadata).data
		?.settled_by_originator_conversation_id;

const alreadyReversedClaimSchema = z.object({
	originator_conversation_id: z.string().min(1),
});

const resolveReversalClaim = async (
	internalAdapter: InternalAdapter,
	refund: RefundResponse,
	resultCode: RefundResultJobData["result_code"],
): Promise<ReversalClaim> => {
	const claimsAlreadyReversed =
		resultCode === DARAJA_REVERSAL_ALREADY_REVERSED ||
		reversalState(refund).conflicting_refund_id !== undefined;
	if (!claimsAlreadyReversed && refund.status !== RefundStatus.FAILED) {
		return { kind: "settle" };
	}
	const siblings = (
		await internalAdapter.findRefundsByPaymentIntent(refund.payment_intent_id)
	).filter((sibling) => sibling.id !== refund.id);
	if (!claimsAlreadyReversed) {
		const settledFromAlreadyReversed = siblings.find(
			(sibling) =>
				sibling.status === RefundStatus.SUCCEEDED &&
				reversalState(sibling).reversal_result_code ===
					DARAJA_REVERSAL_ALREADY_REVERSED,
		);
		return settledFromAlreadyReversed
			? { kind: "flag", claimant: settledFromAlreadyReversed }
			: { kind: "settle" };
	}
	const claimant = siblings.find(holdsReversalClaim);
	if (claimant) {
		return { kind: "flag", claimant };
	}
	const settled = siblings.find(
		(sibling) => sibling.status === RefundStatus.SUCCEEDED,
	);
	if (!settled) {
		return { kind: "settle" };
	}
	return resultCode === DARAJA_REVERSAL_ALREADY_REVERSED
		? { kind: "fail" }
		: { kind: "flag", claimant: settled };
};

const failRefundsFlaggedAgainst = async (
	registry: PaymentErrorRegistry,
	internalAdapter: InternalAdapter,
	apiVersion: ApiVersion,
	settled: RefundResponse,
	settledBy: { providerEventId: string; requestId: string },
) => {
	const released: {
		before: RefundResponse;
		refund: RefundResponse;
		event: EventResponse;
		lastError: PaymentError;
	}[] = [];
	const siblings = await internalAdapter.findRefundsByPaymentIntent(
		settled.payment_intent_id,
	);
	for (const sibling of siblings) {
		if (
			sibling.id === settled.id ||
			sibling.status !== RefundStatus.PROCESSING ||
			reversalState(sibling).conflicting_refund_id !== settled.id
		) {
			continue;
		}
		const current = await internalAdapter.lockRefund(sibling.id);
		if (
			!current ||
			current.status !== RefundStatus.PROCESSING ||
			reversalState(current).conflicting_refund_id !== settled.id
		) {
			continue;
		}
		const failedAt = realClock.now();
		const lastError: PaymentError = paymentErrorForOwner(
			registry,
			{ provider: current.provider },
			"reversal_settled_by_another_refund",
			failedAt,
			reversalState(current).reversal_result_code ?? null,
		);
		const metadata = providerMetadataSchema.parse(current.provider_metadata);
		const failed = await internalAdapter.updateRefundStatusIfCurrent(
			current.id,
			REFUND_FAILED_SOURCES,
			{
				status: RefundStatus.FAILED,
				failed_at: now(),
				last_error: lastError,
				provider_metadata: {
					...metadata,
					reconciliation: {
						...providerMetadataSchema.parse(metadata.reconciliation),
						pending: false,
						resolved_at_ms: failedAt.getTime(),
						settled_refund_id: settled.id,
						settled_provider_event_id: settledBy.providerEventId,
					},
				},
			},
		);
		if (!failed) {
			continue;
		}
		const event = await internalAdapter.createEvent({
			type: EventsEnum.REFUND_FAILED,
			data: { refund: failed, error: lastError },
			object_type: "refund",
			object_id: failed.id,
			api_version: apiVersion,
			request_id: settledBy.requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.REFUND_FAILED,
				failed.id,
			),
		});
		released.push({ before: current, refund: failed, event, lastError });
	}
	return released;
};

const handleRefundResultDurable = async (
	data: RefundResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const refund = await internalAdapter.findRefundById(data.refund_id);
	if (!refund) {
		throw new Error(`Refund ${data.refund_id} not found`);
	}
	return runOnRowClock(internalAdapter, refund.test_clock_id, () =>
		applyRefundResult(
			data,
			context,
			internalAdapter,
			adapter,
			apiVersion,
			refund,
		),
	);
};

const recordRemainderAsExternalReversal = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntentId: string,
	writer: { apiVersion: string; requestId: string },
): Promise<EventResponse[]> => {
	const intent = await internalAdapter.findPaymentIntentById(paymentIntentId);
	if (!intent) return [];
	const remainder = computeRefundableAmount(
		intent.amount,
		await sumRefundAmountHeld(internalAdapter, intent.id),
	);
	if (remainder <= 0) return [];
	const receipt = (
		await internalAdapter.findTransactionsByPaymentIntent(intent.id)
	).find(
		(transaction) => transaction.type === Transaction.PAYMENT,
	)?.provider_reference;
	if (!receipt) return [];
	if (await internalAdapter.findRefundByProviderReference(receipt)) {
		context.logger.warn(
			"Daraja reversal already recorded for the payment receipt; left the remaining amount unrecorded",
			{
				code: "PROVIDER_REVERSAL_NOT_RECORDED",
				reason: "recorded_partially",
				unrecordedAmount: remainder,
				paymentIntentId: intent.id,
			},
		);
		return [];
	}
	return (
		await recordExternalReversal(
			internalAdapter,
			adapter,
			{
				paymentIntentId: intent.id,
				providerReference: receipt,
				amount: remainder,
			},
			writer,
		)
	).events;
};

const LATE_SUCCESS_REVIEW_REASON = "late_success_exceeds_refundable";

const findLateSuccessOverrun = async (
	internalAdapter: InternalAdapter,
	refund: RefundResponse,
) => {
	const [paymentIntent, consumedByOthers] = await Promise.all([
		internalAdapter.findPaymentIntentById(refund.payment_intent_id),
		internalAdapter.sumRefundAmountByPaymentIntent(
			refund.payment_intent_id,
			REFUND_CONSUMING_STATUSES,
			refund.id,
		),
	]);
	const refundable = computeRefundableAmount(
		paymentIntent?.amount ?? 0,
		consumedByOthers,
	);
	return refund.amount > refundable
		? { refund_amount: refund.amount, refundable_amount: refundable }
		: null;
};

const queueUnconfirmedReversalCheck = async (
	context: PaymentContext,
	refund: RefundResponse,
) => {
	if (!context.internalQueues || !isReversalFailureUnconfirmed(refund)) return;
	await enqueueRefundCheckJob(context.internalQueues, {
		refund_id: refund.id,
	});
};

const applyRefundResult = async (
	data: RefundResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	refund: RefundResponse,
) => {
	const reportsReversed =
		data.result_code === 0 ||
		data.result_code === DARAJA_REVERSAL_ALREADY_REVERSED;
	const rawPayload = await storedProviderPayload(
		internalAdapter,
		data.provider_callback_id,
		{
			result_code: data.result_code,
			result_desc: data.result_description,
			transaction_id: data.provider_transaction_id ?? null,
		},
	);
	const statusQueryCode = z.string().safeParse(data.result_code);
	const statusConfirmsFailure =
		statusQueryCode.success &&
		mapDarajaTransactionStatus(statusQueryCode.data) ===
			TransactionStatus.FAILED;

	let reclaimedBalanceEvent: EventResponse | null = null;
	let externalReversalEvents: EventResponse[] = [];
	// SAFETY: widens the null initializer so the closure's later assignment keeps the EventResponse type outside it.
	let reviewEvent = null as EventResponse | null;
	const change = await (async () => {
		try {
			return await atomicStateChange(adapter, internalAdapter, {
				requireTransaction: true,
				execute: async () => {
					await internalAdapter.lockCustomer(refund.customer_id);
					await internalAdapter.lockPaymentIntent(refund.payment_intent_id);
					const providerEvent = await internalAdapter.createProviderEventRecord(
						{
							provider: data.provider,
							provider_account_id: data.provider_account_id,
							event_id: data.provider_event_id,
							event_type: "reversal.result",
							payment_intent_id: refund.payment_intent_id,
							raw_payload: rawPayload,
							payload_hash: data.provider_event_payload_hash,
							status: ProviderEventRecordStatus.PROCESSING,
						},
					);

					const ignored = async () => {
						await internalAdapter.updateProviderEventRecord(providerEvent.id, {
							status: ProviderEventRecordStatus.IGNORED,
							processed_at: realClock.now(),
						});
						return {
							refund: null,
							providerEvent,
							lastError: null,
							revokedGrants: [],
							conflictingRefundId: null,
							releasedRefunds: [],
							failureConfirmed: false,
							unapplied: null,
						};
					};

					const flagUnapplied = async (
						row: RefundResponse,
						unapplied: UnappliedReversalResult,
					) => {
						const flaggedAt = realClock.now();
						if (row.status !== RefundStatus.SUCCEEDED) {
							await internalAdapter.updateRefund(row.id, {
								last_error: paymentErrorForOwner(
									context.paymentRegistry,
									{ provider: row.provider },
									unapplied.code,
									flaggedAt,
									data.result_code,
								),
								provider_metadata: {
									...providerMetadataSchema.parse(row.provider_metadata),
									unapplied_reversal_result_code: data.result_code,
									unapplied_reversal_result_desc: data.result_description,
									unapplied_reversal_transaction_id:
										data.provider_transaction_id ?? null,
									reconciliation: {
										pending: true,
										reason: unapplied.reason,
										flagged_at_ms: flaggedAt.getTime(),
									},
								},
							});
						}
						await internalAdapter.updateProviderEventRecord(providerEvent.id, {
							status: ProviderEventRecordStatus.PROCESSED,
							processed_at: flaggedAt,
						});
						return {
							refund: null,
							providerEvent,
							lastError: null,
							revokedGrants: [],
							conflictingRefundId: null,
							releasedRefunds: [],
							failureConfirmed: false,
							unapplied,
						};
					};

					const current = await internalAdapter.lockRefund(data.refund_id);
					if (data.retired_attempt && data.result_code !== 0) {
						return ignored();
					}
					if (
						data.retired_attempt &&
						current?.status === RefundStatus.SUCCEEDED
					) {
						const originatorId = data.retired_originator_conversation_id;
						const settledBy = settledByRequest(current);
						if (settledBy !== undefined && settledBy === originatorId) {
							return ignored();
						}
						if (
							settledBy === undefined &&
							originatorId &&
							reversalState(current).reversal_result_code ===
								DARAJA_REVERSAL_ALREADY_REVERSED
						) {
							const claimEventId = hashProviderPayload({
								provider: data.provider,
								kind: "reversal.already_reversed.claim",
								refund_id: current.id,
							});
							const claim = await internalAdapter.findProviderEventRecord(
								data.provider,
								data.provider_account_id,
								claimEventId,
							);
							const claimedBy = claim
								? alreadyReversedClaimSchema.safeParse(
										JSON.parse(claim.raw_payload),
									).data?.originator_conversation_id
								: undefined;
							if (!claim) {
								const payload = { originator_conversation_id: originatorId };
								await internalAdapter.createProviderEventRecord({
									provider: data.provider,
									provider_account_id: data.provider_account_id,
									event_id: claimEventId,
									event_type: "reversal.already_reversed.claim",
									payment_intent_id: current.payment_intent_id,
									raw_payload: serializeProviderPayload(payload),
									payload_hash: hashProviderPayload(payload),
									status: ProviderEventRecordStatus.PROCESSED,
									processed_at: realClock.now(),
								});
								return ignored();
							}
							if (claimedBy === originatorId) {
								return ignored();
							}
						}
						return flagUnapplied(current, {
							code: "reversal_late_success",
							reason: "reversal_succeeded_on_two_attempts",
						});
					}
					if (
						current?.status === RefundStatus.SUCCEEDED &&
						data.result_code === 0 &&
						settledByRequest(current) !== undefined
					) {
						return flagUnapplied(current, {
							code: "reversal_late_success",
							reason: "reversal_succeeded_on_two_attempts",
						});
					}
					if (
						current?.status === RefundStatus.CANCELED &&
						data.result_code === 0
					) {
						const reclaim = await reclaimRefundBalance(
							internalAdapter,
							adapter,
							current,
							{ apiVersion, requestId: `cb:${data.provider_event_id}` },
						);
						reclaimedBalanceEvent = reclaim?.event ?? null;
						return flagUnapplied(
							reclaim
								? {
										...current,
										provider_metadata: {
											...providerMetadataSchema.parse(
												current.provider_metadata,
											),
											balance_reclaimed: reclaim.reclaimed,
											balance_reclaim_shortfall: reclaim.shortfall,
										},
									}
								: current,
							{
								code: "reversal_late_success",
								reason: "reversal_succeeded_after_cancel",
							},
						);
					}
					if (
						!current ||
						!(
							current.status === RefundStatus.PROCESSING ||
							((reportsReversed || statusConfirmsFailure) &&
								current.status === RefundStatus.FAILED)
						)
					) {
						return ignored();
					}

					const resultConfirmation: ProviderMetadataPatch = {};
					if (statusConfirmsFailure) {
						resultConfirmation[REVERSAL_FAILURE_CONFIRMED_AT] = realClock
							.now()
							.getTime();
					}
					if (data.retired_originator_conversation_id) {
						resultConfirmation.settled_by_originator_conversation_id =
							data.retired_originator_conversation_id;
					}
					const reversalResultMetadata = {
						...providerMetadataSchema.parse(current.provider_metadata),
						...reversalResultFields(data),
						...resultConfirmation,
					};

					const claim: ReversalClaim = reportsReversed
						? await resolveReversalClaim(
								internalAdapter,
								current,
								data.result_code,
							)
						: { kind: "fail" };
					if (claim.kind === "flag") {
						const flaggedAt = realClock.now();
						await internalAdapter.updateRefund(current.id, {
							last_error: paymentErrorForOwner(
								context.paymentRegistry,
								{ provider: current.provider },
								"reversal_claimed_by_another_refund",
								flaggedAt,
								data.result_code,
							),
							provider_metadata: {
								...reversalResultMetadata,
								conflicting_refund_id: claim.claimant.id,
								reconciliation: {
									pending: true,
									reason: REVERSAL_CLAIMED_BY_ANOTHER_REFUND,
									flagged_at_ms: flaggedAt.getTime(),
								},
							},
						});
						await internalAdapter.updateProviderEventRecord(providerEvent.id, {
							status: ProviderEventRecordStatus.PROCESSED,
							processed_at: flaggedAt,
						});
						return {
							refund: null,
							providerEvent,
							lastError: null,
							revokedGrants: [],
							conflictingRefundId: claim.claimant.id,
							releasedRefunds: [],
							failureConfirmed: false,
							unapplied: null,
						};
					}

					const success = claim.kind === "settle";
					const reversedAmount = data.reversed_amount;
					const requestedAmount = data.retired_attempt
						? data.retired_reversal_amount
						: reversalState(current).reversal_amount;
					if (
						success &&
						reversedAmount !== undefined &&
						requestedAmount !== undefined &&
						reversedAmount !== requestedAmount
					) {
						return flagUnapplied(current, {
							code: "reversal_amount_mismatch",
							reason: "reversal_amount_mismatch",
						});
					}
					if (!success && current.status !== RefundStatus.PROCESSING) {
						if (!statusConfirmsFailure) {
							return ignored();
						}
						const confirmedAt = realClock.now();
						await internalAdapter.updateRefund(current.id, {
							provider_metadata: {
								...providerMetadataSchema.parse(current.provider_metadata),
								reversal_status_result_code: data.result_code,
								reversal_status_result_desc: data.result_description,
								[REVERSAL_FAILURE_CONFIRMED_AT]: confirmedAt.getTime(),
							},
						});
						await internalAdapter.updateProviderEventRecord(providerEvent.id, {
							status: ProviderEventRecordStatus.PROCESSED,
							processed_at: confirmedAt,
						});
						return {
							refund: null,
							providerEvent,
							lastError: null,
							revokedGrants: [],
							conflictingRefundId: null,
							releasedRefunds: [],
							failureConfirmed: true,
							unapplied: null,
						};
					}
					const lastError = success
						? null
						: providerResultError(
								context,
								{ provider: data.provider },
								"refund",
								data.result_code,
								realClock.now(),
							);

					transitionRefund(current.status, {
						type: success ? "REFUND_SUCCEEDED" : "REFUND_FAILED",
					});

					const lateOverrun =
						success && current.status === RefundStatus.FAILED
							? await findLateSuccessOverrun(internalAdapter, refund)
							: null;
					const reviewMetadata = lateOverrun
						? {
								review: {
									reason: LATE_SUCCESS_REVIEW_REASON,
									...lateOverrun,
									flagged_at_ms: realClock.now().getTime(),
								},
							}
						: {};

					const transitioned =
						await internalAdapter.updateRefundStatusIfCurrent(
							data.refund_id,
							[current.status],
							{
								status: success ? RefundStatus.SUCCEEDED : RefundStatus.FAILED,
								...(success
									? succeededRefundFields(data.provider_transaction_id)
									: { failed_at: now(), last_error: lastError }),
								provider_metadata: isReversalClaimedByAnotherRefund(current)
									? {
											...reversalResultMetadata,
											...reviewMetadata,
											reconciliation: {
												...reversalState(current).reconciliation,
												pending: false,
												resolved_at_ms: realClock.now().getTime(),
											},
										}
									: { ...reversalResultMetadata, ...reviewMetadata },
							},
						);
					if (!transitioned) {
						return ignored();
					}

					if (!success) {
						return {
							refund: transitioned,
							providerEvent,
							lastError,
							revokedGrants: [],
							conflictingRefundId: null,
							releasedRefunds: [],
							failureConfirmed: false,
							unapplied: null,
						};
					}

					const releasedRefunds = await failRefundsFlaggedAgainst(
						context.paymentRegistry,
						internalAdapter,
						apiVersion,
						transitioned,
						{
							providerEventId: providerEvent.id,
							requestId: `cb:${data.provider_event_id}`,
						},
					);

					if (lateOverrun) {
						reviewEvent = await internalAdapter.createEvent({
							type: EventsEnum.REFUND_REVIEW_REQUIRED,
							data: {
								refund: transitioned,
								review: {
									reason: LATE_SUCCESS_REVIEW_REASON,
									...lateOverrun,
								},
							},
							object_type: "refund",
							object_id: refund.id,
							api_version: apiVersion,
							request_id: `cb:${data.provider_event_id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.REFUND_REVIEW_REQUIRED,
								refund.id,
							),
						});
						context.logger.error(
							new Error(
								`Refund ${refund.id} succeeded at M-PESA after it was marked FAILED, and other refunds already used the payment's refundable balance`,
							),
							{
								details: {
									operation: "refund_late_success",
									refundId: refund.id,
									paymentIntentId: refund.payment_intent_id,
								},
							},
						);
					}

					const fromBalance = await heldRefundBalance(adapter, refund);
					if (refund.from_balance && fromBalance === 0) {
						context.logger.error(
							new Error(
								`Refund ${refund.id} succeeded at M-PESA after its amount returned to the customer balance; the payout posts against revenue`,
							),
							{
								details: {
									operation: "refund_late_success_after_balance_return",
									refundId: refund.id,
									paymentIntentId: refund.payment_intent_id,
								},
							},
						);
					}
					await postSettledRefund(
						adapter,
						internalAdapter,
						refund,
						fromBalance,
						context.paymentRegistry,
					);
					const revokedGrants = await revokeBenefitsForRefundedPayment(
						context,
						{ paymentIntentId: refund.payment_intent_id },
					);
					if (data.result_code === DARAJA_REVERSAL_ALREADY_REVERSED) {
						externalReversalEvents = await recordRemainderAsExternalReversal(
							context,
							internalAdapter,
							adapter,
							refund.payment_intent_id,
							{ apiVersion, requestId: `cb:${data.provider_event_id}` },
						);
					}

					return {
						refund: transitioned,
						providerEvent,
						lastError: null,
						revokedGrants,
						conflictingRefundId: null,
						releasedRefunds,
						failureConfirmed: false,
						unapplied: null,
					};
				},
				event: (result) => {
					if (!result.refund) return null;
					const fields = {
						object_type: "refund",
						object_id: refund.id,
						api_version: apiVersion,
						request_id: `cb:${data.provider_event_id}`,
					};
					return result.lastError === null
						? {
								type: EventsEnum.REFUND_SUCCEEDED,
								data: { refund: result.refund },
								...fields,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.REFUND_SUCCEEDED,
									refund.id,
								),
							}
						: {
								type: EventsEnum.REFUND_FAILED,
								data: { refund: result.refund, error: result.lastError },
								...fields,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.REFUND_FAILED,
									refund.id,
								),
							};
				},
				afterEvent: async ({ result }) => {
					if (!result.refund) return;
					await internalAdapter.updateProviderEventRecord(
						result.providerEvent.id,
						{
							status: ProviderEventRecordStatus.PROCESSED,
							processed_at: realClock.now(),
						},
					);
				},
			});
		} catch (error) {
			reclaimedBalanceEvent = null;
			externalReversalEvents = [];
			reviewEvent = null;
			if (isUniqueConstraintViolation(error)) {
				return {
					result: {
						refund: null,
						providerEvent: null,
						lastError: null,
						revokedGrants: [],
						conflictingRefundId: null,
						releasedRefunds: [],
						failureConfirmed: false,
						unapplied: null,
					},
					event: null,
				};
			}
			throw error;
		}
	})();
	await runCustomerBalanceEffects(context, { event: reclaimedBalanceEvent });
	for (const event of externalReversalEvents) {
		await runWorkerPostCommitEffects(
			context,
			event,
			"refund.external_reversal",
		);
	}
	if (reviewEvent) {
		await runWorkerPostCommitEffects(
			context,
			reviewEvent,
			"refund.review_required",
		);
	}

	if (change.result.conflictingRefundId) {
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.REFUSED,
			outcome_code: "reversal_claimed_by_another_refund",
			refund_id: data.refund_id,
		});
		context.logger.error(
			new Error(
				`Refund ${refund.id}: M-PESA reported the payment reversed, and refund ${change.result.conflictingRefundId} on the same payment also claims that reversal; left for reconciliation`,
			),
			{
				details: {
					operation: "refund_reversal_claimed_by_another_refund",
					refundId: refund.id,
					paymentIntentId: refund.payment_intent_id,
					conflictingRefundId: change.result.conflictingRefundId,
				},
			},
		);
		return;
	}

	if (change.result.unapplied) {
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.REFUSED,
			outcome_code: change.result.unapplied.code,
			refund_id: data.refund_id,
		});
		context.logger.error(
			new Error(
				`Refund ${refund.id}: M-PESA reported a reversal result Senly did not apply (${change.result.unapplied.reason}); left for reconciliation`,
			),
			{
				details: {
					operation: "refund_reversal_result_unapplied",
					refundId: refund.id,
					paymentIntentId: refund.payment_intent_id,
					reason: change.result.unapplied.reason,
				},
			},
		);
		return;
	}

	if (change.result.failureConfirmed) {
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.PROCESSED,
			refund_id: data.refund_id,
			provider_event_record_id: change.result.providerEvent?.id,
		});
		return;
	}

	if (!change.result.refund) {
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.DUPLICATE,
			refund_id: data.refund_id,
		});
		const stored = await internalAdapter.findRefundById(data.refund_id);
		if (stored) await queueUnconfirmedReversalCheck(context, stored);
		return;
	}
	await recordCallbackOutcome(context, data.provider_callback_id, {
		outcome: ProviderCallbackOutcome.PROCESSED,
		refund_id: data.refund_id,
		provider_event_record_id: change.result.providerEvent?.id,
	});

	const { lastError } = change.result;
	const success = lastError === null;
	await emitRefundLifecycle(
		context,
		internalAdapter,
		{ result: change.result.refund, event: change.event },
		{
			scope: success ? "refund.succeeded" : "refund.failed",
			runtimeType: success ? "refund.succeeded" : "refund.failed",
			action: success ? "succeeded" : "failed",
			objectId: refund.id,
			outcome: success ? "succeeded" : "failed",
			before: refund,
			error:
				lastError === null
					? undefined
					: {
							name: "ProviderError",
							message: lastError.message,
							code: lastError.code,
							statusCode: 402,
						},
		},
	);

	for (const released of change.result.releasedRefunds) {
		await emitRefundLifecycle(
			context,
			internalAdapter,
			{ result: released.refund, event: released.event },
			{
				scope: "refund.failed",
				runtimeType: "refund.failed",
				action: "failed",
				objectId: released.refund.id,
				outcome: "failed",
				before: released.before,
				error: {
					name: "ProviderError",
					message: released.lastError.message,
					code: released.lastError.code,
					statusCode: 402,
				},
			},
		);
	}

	for (const revoked of change.result.revokedGrants) {
		try {
			await announceRevokedGrant(context, revoked);
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_revoke_announce_failed",
						grantId: revoked.id,
					},
				},
			);
		}
	}

	await queueUnconfirmedReversalCheck(context, change.result.refund);
};

export const applyRefundCheckOutcome = (
	input: {
		refundId: string;
		provider: string;
		account: string;
		eventId: string;
		eventPayloadHash: string;
		outcome: "succeeded" | "failed" | "expired" | "canceled";
		providerCode?: string;
		receipt?: string | null;
		amount?: number;
	},
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) =>
	handleRefundResult(
		{
			refund_id: input.refundId,
			provider: input.provider,
			provider_account_id: input.account,
			provider_event_id: input.eventId,
			provider_event_payload_hash: input.eventPayloadHash,
			result_code:
				input.outcome === "succeeded"
					? 0
					: (input.providerCode ?? input.outcome),
			result_description: `Refund ${input.outcome}`,
			provider_transaction_id: input.receipt ?? undefined,
			reversed_amount: input.amount,
		},
		context,
		internalAdapter,
		adapter,
		apiVersion,
	);

export const handleRefundResult = async (
	data: RefundResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) =>
	withDuplicateWorkGuard(
		{
			redis: context.options.redis,
			key: `coord:refund:result:${data.provider}:${data.provider_event_id}`,
			ttlMs: 30_000,
			logger: context.logger,
			runWhenContended: true,
			fields: {
				provider: {
					provider: data.provider,
					providerEventId: data.provider_event_id,
					providerAccountId: data.provider_account_id,
					callbackType: "reversal.result",
				},
				queue: {
					queueName: "payment",
					workerName: "payment-worker",
				},
				details: {
					coordinationMode: "best_effort",
					correctnessBoundary: "database",
				},
			},
		},
		() =>
			handleRefundResultDurable(
				data,
				context,
				internalAdapter,
				adapter,
				apiVersion,
			),
	);
