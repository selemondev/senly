import type { PaymentError } from "@senly/errors/types";
import { benefitFulfillmentLifecycle } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import {
	AuditAction,
	AuditActor,
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	EventsEnum,
	PaymentIntentStatus,
	ProviderCallbackOutcome,
} from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { expireMeterCreditWithState } from "@/core/benefits/credit-expiry";
import {
	MAX_FULFILLMENT_ATTEMPTS,
	recordFulfillmentTransition,
	RETRIABLE_FAILED_FULFILLMENT_STATUSES,
	STALE_PENDING_FULFILLMENT_STATUSES,
} from "@/core/benefits/fulfillment-events";
import { settleCheckoutForPaidIntent } from "@/core/checkout/settle-paid-checkout";
import {
	isBreakerRefusal,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	applyBalanceToInvoice,
	isBalanceFundingIntent,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { completePaymentMethodConfirmation } from "@/core/customer-portal/payment-method-confirmation";
import { attemptProviderMetadata } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import type { InvoicePaymentOutcome } from "@/core/invoices/settle-invoice";
import {
	applySucceededPaymentToInvoice,
	resumeAutomaticRefund,
	resumeReceiptRefund,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import {
	currentPromptRound,
	failStkAttempt,
	isLivePaymentAttempt,
	markStkAttemptOutcomeUnknown,
	noteLiveStkAttempt,
	readAttemptRound,
	recordStkAttemptPrompt,
	releaseStkAttempt,
	settleStkAttempt,
	stkAttemptReference,
	stkSendPhase,
	type StkSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import { isCallbackAmountAcceptable } from "@/core/payments/callback-amount";
import { postPaymentCapture } from "@/core/payments/capture";
import { recordCallbackOutcome } from "@/core/payments/inbound/callback-log";
import { announceLinkedPaymentReceipt } from "@/core/payments/linked-payment-receipt";
import {
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import { isClaimableReceipt } from "@/core/payments/payment-receipt-state";
import {
	adoptReceiptAsTransactionReference,
	recordStkPaymentTransaction,
} from "@/core/payments/payment-transaction";
import type { PaymentVerificationOutcome } from "@/core/payments/progress-events";
import {
	emitPaymentProgress,
	maskPhoneNumber,
	PaymentProgress,
} from "@/core/payments/progress-events";
import {
	paymentErrorForOwner,
	providerResultError,
} from "@/core/payments/provider-errors";
import {
	providerMetadataRecord,
	stkResultMetadata,
} from "@/core/payments/provider-metadata";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { PULL_RECOVERY_SWEEP_EVERY_MS } from "@/core/payments/pull-sweeper";
import { recordIntentReceiptAllocation } from "@/core/payments/receipt-allocations";
import { wakeRefundsAwaitingReceipt } from "@/core/payments/refund-reversal-claim";
import {
	type NormalizedTransactionState,
	sweepIntent,
} from "@/core/payments/status-sweeper";
import {
	bookStkDuplicateCharge,
	findBookedStkDuplicateCharge,
	isBookedStkDuplicateCharge,
	isDuplicateChargeIntent,
	runStkDuplicateChargeEffects,
} from "@/core/payments/stk-duplicate-charge";
import {
	bookStkPromptCharge,
	findUnreportedStkPrompt,
	isPaidReceiptKnown,
	scheduleStkPromptChargeChecks,
	stkPromptWindow,
} from "@/core/payments/stk-prompt-charge-check";
import {
	findStkPromptReceipts,
	stkAccountReference,
	stkReceiptNumber,
} from "@/core/payments/stk-receipt";
import { verifyStkReceipt } from "@/core/payments/stk-receipt-verification";
import { flagStkReconciliation } from "@/core/payments/stk-reconciliation";
import { dispatchPluginLifecycleHook } from "@/core/plugins/runtime";
import {
	DARAJA_NETWORK_ID,
	DARAJA_PROVIDER_ID,
	type DarajaAdapter,
	formatDarajaTimestamp,
	isDarajaAdapter,
	mapStkQueryResult,
} from "@/core/providers/daraja";
import {
	getCallbackTokenSecret,
	signCallbackToken,
} from "@/core/providers/daraja/callback-token";
import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import {
	classifyProviderInitiationFailure,
	isFinalProviderRefusal,
} from "@/core/providers/daraja/initiation-outcome";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "@/core/providers/daraja/stk-result-codes";
import type {
	STKPushResponse,
	STKQueryResponse,
} from "@/core/providers/daraja/types";
import {
	isDarajaPullConfigured,
	isDarajaTransactionStatusConfigured,
	normalizePhoneNumber,
} from "@/core/providers/daraja/utils";
import { hashProviderPayload } from "@/core/providers/provider-events";
import { withDuplicateWorkGuard } from "@/core/redis";
import type {
	BenefitGrantResponse,
	BenefitResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type { InvoicePaymentFailure } from "@/core/subscriptions/dunning";
import {
	dunningPolicyOf,
	recordInvoicePaymentFailure,
	runInvoicePaymentFailureEffects,
} from "@/core/subscriptions/dunning";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentCallbackJobData,
	StkPromptChargeCheckJobData,
	StkReceiptVerificationJobData,
	PaymentInitiationJobData,
	PaymentStatusCheckJobData,
	ReceiptVerifyJobData,
} from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

import { unrecoverableError } from "../bullmq";
import {
	enqueueAttemptCheckJob,
	enqueuePaymentCallback,
	scheduleAttemptCheckJob,
} from "../queues/jobs";
import {
	type DarajaAdapterResolver,
	callDarajaThroughBreaker,
	resolveRowDarajaAdapter,
	storedProviderPayload,
} from "./provider-calls";
import {
	getWorkerApiEventMeta,
	runOnRowClock,
	runWorkerPostCommitEffects,
} from "./shared";

const PAYMENT_SUCCEEDED_SOURCES = paymentIntentLifecycle.sources({
	type: "PAYMENT_SUCCEEDED",
});
const ATTEMPT_FAILED_SOURCES = paymentIntentLifecycle.sources({
	type: "ATTEMPT_FAILED",
});

const STK_STATUS_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;
const RETRYABLE_FULFILLMENT_STATUSES = benefitFulfillmentLifecycle.sources({
	type: "RETRY",
});

const getPaymentStatusRetryDelay = (attempt: number) =>
	STK_STATUS_RETRY_DELAYS_MS[
		Math.min(Math.max(attempt - 1, 0), STK_STATUS_RETRY_DELAYS_MS.length - 1)
	];

const reschedulePaymentStatusCheck = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	data: PaymentStatusCheckJobData,
	paymentIntent: PaymentIntentResponse,
) => {
	if (data.attempt >= data.max_attempts) {
		return false;
	}

	const attempt = data.attempt + 1;
	const delay = getPaymentStatusRetryDelay(attempt);
	const attempts = await internalAdapter.listPaymentAttemptsForIntent(
		paymentIntent.id,
	);
	const matched =
		attempts.find(
			(row) => row.provider_reference === data.provider_transaction_id,
		) ?? attempts[attempts.length - 1];
	await scheduleAttemptCheckJob(
		queues,
		{
			attempt_id: matched?.id ?? paymentIntent.id,
			attempt,
			network: matched?.network,
		},
		delay ?? 0,
	);
	emitPaymentProgress(context, PaymentProgress.RETRY_SCHEDULED, paymentIntent, {
		attempt,
		max_attempts: data.max_attempts,
		next_attempt_at: new Date(
			realClock.now().getTime() + (delay ?? 0),
		).toISOString(),
	});
	return true;
};

const providerResultCode = (resultCode: string): number | string => {
	const trimmed = resultCode.trim();
	return /^-?\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
};

export const enqueueProviderPaymentResult = async (
	queues: InternalQueues,
	data: {
		provider: string;
		provider_account_id: string;
		payment_intent_id: string;
		provider_transaction_id: string;
		result_code: number | string;
		result_description: string;
		amount: number;
		provider_payload: Record<string, unknown>;
	},
) => {
	const providerEventPayload = {
		provider: data.provider,
		provider_account_id: data.provider_account_id,
		checkout_request_id: data.provider_transaction_id,
		result_code: data.result_code,
		raw_callback: data.provider_payload,
	};

	const { provider_payload: providerPayload, ...job } = data;
	await enqueuePaymentCallback(queues, {
		...job,
		provider_event_id: hashProviderPayload(providerEventPayload),
		provider_event_payload_hash: hashProviderPayload(providerPayload),
	});
};

const recordVerifiedStkReceipt = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
	receiptNumber: string,
	paymentRegistry?: ProviderRegistry,
) => {
	const state = await readIntentProviderState(
		internalAdapter,
		paymentIntent.id,
	);
	const completedAt =
		paymentIntent.completed_at ?? Math.floor(now().getTime() / 1000);
	const charged = quantizeToAmountStep(
		paymentIntent.amount,
		providerAmountStep(
			paymentRegistry?.router(),
			state.provider,
			paymentIntent.currency,
		),
	);
	return internalAdapter.recordPushPromptReceipt({
		provider: "DARAJA",
		provider_transaction_id: receiptNumber,
		payment_reference: receiptNumber,
		amount: charged,
		currency: paymentIntent.currency,
		provider_transaction_time: formatDarajaTimestamp(completedAt * 1000),
		occurred_at: completedAt,
		account:
			paymentRegistry?.router().byNetwork(DARAJA_NETWORK_ID, {
				testClock: Boolean(paymentIntent.test_clock_id),
			})?.network.accounts[0] ?? "",
		payer_phone_number: state.phone_number,
		normalized_payer_phone_number: state.phone_number,
		payer_is_masked: false,
		payment_intent_id: paymentIntent.id,
		raw: {
			checkout_request_id: state.provider_transaction_id,
			provider_receipt_number: receiptNumber,
		},
		network: DARAJA_NETWORK_ID,
		asset_id: paymentIntent.currency,
		asset_amount: String(charged),
	});
};

export const handlePaymentInitiation = async (
	data: PaymentInitiationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		data.payment_intent_id,
	);
	if (!paymentIntent) {
		throw new Error(`Payment intent ${data.payment_intent_id} not found`);
	}
	const darajaAdapter = await resolveRowDarajaAdapter(
		darajaAdapterFor,
		paymentIntent.test_clock_id,
	);
	return runOnRowClock(internalAdapter, paymentIntent.test_clock_id, () =>
		pushStk(
			{ ...data, provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID },
			context,
			internalAdapter,
			queues,
			breakers,
			darajaAdapter,
			paymentIntent,
		),
	);
};

const pushStk = async (
	data: PaymentInitiationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaAdapter: DarajaAdapter,
	paymentIntent: PaymentIntentResponse,
) => {
	if (paymentIntent.status !== PaymentIntentStatus.PROCESSING) return;

	const intentState = await readIntentProviderState(
		internalAdapter,
		paymentIntent.id,
	);
	const claim = await internalAdapter.claimPaymentInitiationAttempt(
		data.payment_intent_id,
		data.initiation_attempt,
	);
	if (!claim.claimed) {
		const current = claim.paymentIntent;
		if (!current || current.status !== PaymentIntentStatus.PROCESSING) {
			return;
		}
		const currentState = await readIntentProviderState(
			internalAdapter,
			current.id,
		);
		const attemptState = claim.phase;
		if (
			attemptState === "prompt_stored" &&
			currentState.provider_transaction_id
		) {
			await scheduleFirstStkStatusCheck(queues, internalAdapter, data, {
				checkoutRequestId: currentState.provider_transaction_id,
			});
		} else if (SENT_PHASES.includes(attemptState)) {
			await recordUnknownInitiationOutcome(
				context,
				internalAdapter,
				data,
				current,
			);
		}
		return;
	}

	const callbackSecret = getCallbackTokenSecret();
	const callbackToken = callbackSecret
		? signCallbackToken(data.payment_intent_id, callbackSecret, realClock.now())
		: undefined;

	let stkResult: STKPushResponse;
	try {
		stkResult = await callDarajaThroughBreaker(
			breakers,
			paymentIntent.test_clock_id,
			"collect.send",
			(signal) => {
				emitPaymentProgress(
					context,
					PaymentProgress.PROMPT_REQUESTED,
					paymentIntent,
					{
						phone: maskPhoneNumber(intentState.phone_number),
					},
				);
				return darajaAdapter.directClient.stkPush(
					{
						phone_number: intentState.phone_number,
						amount: data.amount,
						account_reference: stkAccountReference(paymentIntent),
						transaction_desc: data.description,
						callback_token: callbackToken,
					},
					{ signal },
				);
			},
		);
	} catch (err) {
		if (isBreakerRefusal(err)) {
			await releaseStkSend(context, internalAdapter, data);
			throw err;
		}
		if (
			classifyProviderInitiationFailure(err).kind ===
			"ambiguous_transport_failure"
		) {
			await recordUnknownInitiationOutcome(
				context,
				internalAdapter,
				data,
				paymentIntent,
			);
			return;
		}

		const lastError = paymentErrorFromCause(
			context,
			{ provider: data.provider },
			err,
			realClock.now(),
			"payment_initiation_failed",
		);
		const released = await releaseStkSend(context, internalAdapter, data, {
			last_error: lastError,
		});
		if (released) {
			emitPaymentProgress(context, PaymentProgress.PROMPT_REJECTED, {
				...paymentIntent,
				last_error: lastError,
			});
		}

		if (isFinalProviderRefusal(err)) {
			throw Object.assign(unrecoverableError(err.message), { cause: err });
		}
		throw err;
	}

	const prompt = {
		checkoutRequestId: stkResult.CheckoutRequestID,
		merchantRequestId: stkResult.MerchantRequestID,
	};
	let recorded: StkSendPhase | null;
	try {
		recorded = await recordStkPrompt(
			context,
			internalAdapter,
			data.payment_intent_id,
			data.initiation_attempt,
			prompt,
			intentState.phone_number,
		);
	} catch (error) {
		context.logger.warn(
			"Could not store the STK prompt reference; its callback matches the unrecorded prompt",
			{
				payment: { paymentIntentId: data.payment_intent_id },
				provider: {
					provider: data.provider,
					providerTransactionId: prompt.checkoutRequestId,
				},
				details: {
					error: {
						message: error instanceof Error ? error.message : String(error),
					},
				},
			},
		);
		try {
			await scheduleFirstStkStatusCheck(queues, internalAdapter, data, prompt);
		} catch (scheduleError) {
			context.logger.warn(
				"Could not schedule the STK status check; the status poll queries this prompt instead",
				{
					payment: { paymentIntentId: data.payment_intent_id },
					provider: {
						provider: data.provider,
						providerTransactionId: prompt.checkoutRequestId,
					},
					details: {
						error: {
							message:
								scheduleError instanceof Error
									? scheduleError.message
									: String(scheduleError),
						},
					},
				},
			);
		}
		return;
	}
	if (recorded !== "prompt_stored") return;
	emitPaymentProgress(context, PaymentProgress.PROMPT_ACCEPTED, paymentIntent, {
		checkout_request_id: prompt.checkoutRequestId,
	});

	try {
		await scheduleFirstStkStatusCheck(queues, internalAdapter, data, prompt);
	} catch (error) {
		context.logger.warn(
			"Could not schedule the STK status check; the status poll queries this prompt instead",
			{
				payment: { paymentIntentId: data.payment_intent_id },
				provider: {
					provider: data.provider,
					providerTransactionId: prompt.checkoutRequestId,
				},
				details: {
					error: {
						message: error instanceof Error ? error.message : String(error),
					},
				},
			},
		);
	}
};

type StkPrompt = { checkoutRequestId: string; merchantRequestId?: string };

const scheduleFirstStkStatusCheck = async (
	queues: InternalQueues,
	internalAdapter: InternalAdapter,
	data: PaymentInitiationJobData,
	prompt: StkPrompt,
) => {
	const attempts = await internalAdapter.listPaymentAttemptsForIntent(
		data.payment_intent_id,
	);
	const matched =
		attempts.find(
			(row) => row.provider_reference === prompt.checkoutRequestId,
		) ?? attempts[attempts.length - 1];
	return scheduleAttemptCheckJob(
		queues,
		{
			attempt_id: matched?.id ?? data.payment_intent_id,
			attempt: 1,
			network: matched?.network,
		},
		getPaymentStatusRetryDelay(1) ?? 30_000,
	);
};

const SENT_PHASES: readonly StkSendPhase[] = [
	"sent_without_prompt",
	"outcome_unknown",
];

const PROMPT_PHASES: readonly StkSendPhase[] = [
	...SENT_PHASES,
	"prompt_stored",
	"superseded",
];

const inStkSendPhase = async <T>(
	context: Pick<PaymentContext, "adapter">,
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	attempt: string | undefined,
	phases: readonly StkSendPhase[],
	run: (current: PaymentIntentResponse, phase: StkSendPhase) => Promise<T>,
): Promise<T | null> =>
	await runWithTransaction(
		context.adapter,
		async () => {
			await internalAdapter.lockPaymentIntent(paymentIntentId);
			const current =
				await internalAdapter.findPaymentIntentById(paymentIntentId);
			if (!current) return null;
			const phase =
				current.status === PaymentIntentStatus.SUCCEEDED
					? "superseded"
					: stkSendPhase(
							await readAttemptRound(internalAdapter, paymentIntentId, {
								lock: true,
							}),
							attempt,
						);
			return phases.includes(phase) ? run(current, phase) : null;
		},
		{ requireTransaction: true },
	);

const recordStkPrompt = (
	context: Pick<PaymentContext, "adapter"> &
		Partial<Pick<PaymentContext, "paymentRegistry">>,
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	attempt: string | undefined,
	prompt: Required<StkPrompt>,
	phoneNumber: string,
): Promise<StkSendPhase | null> =>
	inStkSendPhase(
		context,
		internalAdapter,
		paymentIntentId,
		attempt,
		PROMPT_PHASES,
		async (current, phase) => {
			const stores = {
				adapter: context.adapter,
				internalAdapter,
				paymentRegistry: context.paymentRegistry,
			};
			if (phase === "superseded") {
				await recordStkAttemptPrompt(stores, current, attempt, {
					...prompt,
					phoneNumber,
					superseded: true,
				});
				return "superseded";
			}
			await recordStkAttemptPrompt(stores, current, attempt, {
				...prompt,
				phoneNumber,
				superseded: false,
				clearOutcomeUnknown:
					current.latest_attempt?.last_error?.code ===
					"provider_outcome_unknown",
			});
			return "prompt_stored";
		},
	);

const writeSentStkAttempt = (
	context: Pick<PaymentContext, "adapter">,
	internalAdapter: InternalAdapter,
	data: PaymentInitiationJobData,
	write: (current: PaymentIntentResponse) => Promise<void>,
) =>
	inStkSendPhase(
		context,
		internalAdapter,
		data.payment_intent_id,
		data.initiation_attempt,
		SENT_PHASES,
		async (current) => {
			await write(current);
			return true;
		},
	);

const releaseStkSend = (
	context: Pick<PaymentContext, "adapter"> &
		Partial<Pick<PaymentContext, "paymentRegistry">>,
	internalAdapter: InternalAdapter,
	data: PaymentInitiationJobData,
	fields: { last_error?: PaymentError } = {},
) =>
	writeSentStkAttempt(context, internalAdapter, data, (current) =>
		releaseStkAttempt(
			{
				adapter: context.adapter,
				internalAdapter,
				paymentRegistry: context.paymentRegistry,
			},
			current,
			data.initiation_attempt,
			fields.last_error !== undefined
				? { lastError: fields.last_error }
				: undefined,
		),
	);

const recordUnknownInitiationOutcome = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	data: PaymentInitiationJobData,
	paymentIntent: PaymentIntentResponse,
) => {
	const lastError = paymentErrorForOwner(
		context.paymentRegistry,
		{ provider: data.provider },
		"provider_outcome_unknown",
		realClock.now(),
	);
	const marked = await writeSentStkAttempt(
		context,
		internalAdapter,
		data,
		(current) =>
			markStkAttemptOutcomeUnknown(
				{
					adapter: context.adapter,
					internalAdapter,
					paymentRegistry: context.paymentRegistry,
				},
				current,
				data.initiation_attempt,
				{ lastError },
			),
	);
	if (!marked) return;
	emitPaymentProgress(context, PaymentProgress.PROMPT_UNCONFIRMED, {
		...paymentIntent,
		last_error: lastError,
	});
};

export type StkCallbackVerifier = {
	queues: InternalQueues;
	breakers: ProviderCircuitBreakers;
	darajaAdapterFor: DarajaAdapterResolver;
};

const STK_RECEIPT_HOLDER_WINDOW_MS = 6 * 60 * 60_000;

const storeVerifiedStkReceipt = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	paymentIntent: PaymentIntentResponse,
	receipt: string,
	apiVersion: ApiVersion,
	requestId: string,
) => {
	const paybillHolder =
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			receipt,
		);
	const completedMs =
		(paymentIntent.completed_at ?? now().getTime() / 1000) * 1000;
	const siblings =
		await internalAdapter.findSucceededPaymentIntentsCompletedBetween(
			new Date(completedMs - STK_RECEIPT_HOLDER_WINDOW_MS),
			new Date(completedMs + STK_RECEIPT_HOLDER_WINDOW_MS),
		);
	const siblingAttempts =
		siblings.length > 0
			? await internalAdapter.findLatestPaymentAttempts(
					siblings.map((sibling) => sibling.id),
				)
			: new Map();
	const heldElsewhere =
		(paybillHolder?.payment_intent_id &&
			stripPrefix(paybillHolder.payment_intent_id) !==
				stripPrefix(paymentIntent.id)) ||
		siblings.some(
			(sibling) =>
				stripPrefix(sibling.id) !== stripPrefix(paymentIntent.id) &&
				stkReceiptNumber({
					provider_metadata: attemptProviderMetadata(
						siblingAttempts.get(sibling.id),
					),
				}) === receipt,
		);
	if (heldElsewhere) {
		context.logger.warn(
			"Verified M-PESA receipt is already recorded for another payment intent; it was not stored on this one",
			{ payment: { paymentIntentId: paymentIntent.id } },
		);
		return;
	}
	let previousLatestAttempt: PaymentIntentResponse["latest_attempt"] = null;
	const stored = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await internalAdapter.lockPaymentIntent(paymentIntent.id);
			const lockedAttempt = (
				await internalAdapter.findLatestPaymentAttempts([paymentIntent.id])
			).get(paymentIntent.id);
			const lockedMetadata = attemptProviderMetadata(lockedAttempt);
			const updated = await internalAdapter.updatePaymentIntentUnderLock(
				paymentIntent.id,
				(current) => {
					if (stkReceiptNumber({ provider_metadata: lockedMetadata })) {
						return null;
					}
					previousLatestAttempt = current.latest_attempt;
					return {
						provider_metadata: {
							...providerMetadataRecord({ provider_metadata: lockedMetadata }),
							provider_receipt_number: receipt,
						},
					};
				},
			);
			if (updated) {
				await adoptReceiptAsTransactionReference(
					internalAdapter,
					paymentIntent.id,
					receipt,
				);
				await recordVerifiedStkReceipt(
					internalAdapter,
					updated,
					receipt,
					context.paymentRegistry,
				);
			}
			return updated;
		},
		event: (updated) =>
			updated
				? {
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: updated,
							previous_attributes: { latest_attempt: previousLatestAttempt },
						},
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_UPDATED,
							`${paymentIntent.id}:receipt`,
						),
					}
				: null,
	});
	const updatedPaymentIntent = stored.result;
	if (!updatedPaymentIntent) return;
	await runWorkerPostCommitEffects(
		context,
		stored.event,
		"payment_intent.stk_receipt_stored",
		async () => {
			emitEvent(context, {
				type: "payment_intent.updated",
				data: buildEventData({
					domain: "payment_intent",
					action: "updated",
					resource: updatedPaymentIntent,
					apiEvent: getWorkerApiEventMeta(stored.event),
					details: {
						previousAttributes: { latest_attempt: previousLatestAttempt },
					},
				}),
			});
		},
	);
	await wakeRefundsAwaitingReceipt(context, paymentIntent.id);
};

const queueDownReceiptCandidate = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	data: PaymentCallbackJobData,
) => {
	const candidates = await internalAdapter.findQueueDownStkCallbackReceipts(
		data.provider_transaction_id,
	);
	if (candidates.length > 1) {
		context.logger.warn(
			"STK callbacks for one checkout request reported different receipts; none is verified",
			{ payment: { paymentIntentId: data.payment_intent_id } },
		);
		return null;
	}
	return candidates[0] ?? null;
};

const startStkReceiptVerification = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	verifier: StkCallbackVerifier | undefined,
	data: PaymentCallbackJobData,
) => {
	try {
		if (data.receipt_verified || data.result_code !== 0) return;
		const current = await internalAdapter.findPaymentIntentById(
			data.payment_intent_id,
		);
		if (current?.status !== PaymentIntentStatus.SUCCEEDED) {
			return;
		}
		const currentState = await readIntentProviderState(
			internalAdapter,
			current.id,
		);
		if (
			stkReceiptNumber({ provider_metadata: currentState.provider_metadata }) ||
			currentState.provider_transaction_id !== data.provider_transaction_id
		) {
			return;
		}
		const candidate =
			data.provider_receipt_number ??
			(await queueDownReceiptCandidate(context, internalAdapter, data));
		if (!candidate) return;
		if (!verifier) {
			context.logger.warn(
				"An STK receipt needs a Transaction Status query but the worker has no Daraja client",
				{ payment: { paymentIntentId: current.id } },
			);
			return;
		}
		if (!current.test_clock_id && !isDarajaTransactionStatusConfigured()) {
			context.logger.warn(
				"An STK receipt stays unstored: set DARAJA_INITIATOR_NAME and a security credential to query Transaction Status",
				{ payment: { paymentIntentId: current.id } },
			);
			return;
		}
		await verifyStkReceipt(
			{
				internalAdapter,
				queues: verifier.queues,
				redis: context.options.redis,
				client: (
					await resolveRowDarajaAdapter(
						verifier.darajaAdapterFor,
						current.test_clock_id,
					)
				).directClient,
				logger: context.logger,
			},
			{ callback: { ...data, provider_receipt_number: candidate }, attempt: 0 },
		);
	} catch (error) {
		context.logger.warn("Could not start the STK receipt verification", {
			payment: { paymentIntentId: data.payment_intent_id },
			error: {
				message: error instanceof Error ? error.message : String(error),
			},
		});
	}
};

export const handleStkReceiptVerification = async (
	data: StkReceiptVerificationJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	darajaAdapterFor: DarajaAdapterResolver,
	scheduleNext?: (
		nextData: ReceiptVerifyJobData,
		delayMs: number,
	) => Promise<void>,
) => {
	const intent = await internalAdapter.findPaymentIntentById(
		data.callback.payment_intent_id,
	);
	return verifyStkReceipt(
		{
			internalAdapter,
			queues,
			redis: context.options.redis,
			client: (
				await resolveRowDarajaAdapter(
					darajaAdapterFor,
					intent?.test_clock_id ?? null,
				)
			).directClient,
			logger: context.logger,
			scheduleNext,
		},
		data,
	);
};

export type LatePromptCheck =
	| { outcome: "settled" | "unpaid" | "unresolved" | "booked" }
	| { outcome: "rechecking"; delayMs: number };

const checkStkPromptCharge = async (
	check: { checkoutRequestId: string; step: number },
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	verifier: Pick<StkCallbackVerifier, "breakers" | "darajaAdapterFor">,
	paid: PaymentIntentResponse,
): Promise<LatePromptCheck> => {
	const stores = {
		adapter,
		internalAdapter,
		internalQueues: context.internalQueues,
	};
	const prompt = await findUnreportedStkPrompt(
		stores,
		paid,
		check.checkoutRequestId,
	);
	if (!prompt) return { outcome: "settled" };
	const window = stkPromptWindow(
		prompt,
		context.paymentRegistry.timing(
			prompt.provider,
			paid.test_clock_id ?? null,
		) ?? undefined,
	);
	const fields = {
		payment: { paymentIntentId: paid.id },
		provider: {
			provider: "DARAJA",
			providerTransactionId: check.checkoutRequestId,
		},
		details: { operation: "attempt_check", attempt: check.step },
	};
	const unresolved = (reason: string): LatePromptCheck => {
		context.logger.error(
			new Error(
				`M-PESA prompt ${check.checkoutRequestId} on paid payment intent ${paid.id} is unresolved: ${reason}`,
			),
			fields,
		);
		return { outcome: "unresolved" };
	};
	const checkAgain = (
		reason: string,
		delayMs: number = PULL_RECOVERY_SWEEP_EVERY_MS,
	): LatePromptCheck =>
		!window || now().getTime() >= window.watch_until.getTime()
			? unresolved(reason)
			: { outcome: "rechecking", delayMs };

	const darajaAdapter = await resolveRowDarajaAdapter(
		verifier.darajaAdapterFor,
		paid.test_clock_id,
	);
	let query: STKQueryResponse;
	try {
		query = await callDarajaThroughBreaker(
			verifier.breakers,
			paid.test_clock_id,
			"collect.query",
			(signal) =>
				darajaAdapter.directClient.stkQuery(
					{ checkout_request_id: check.checkoutRequestId },
					{ signal },
				),
		);
	} catch (error) {
		return checkAgain(
			`Daraja did not answer the STK query: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (query.ResponseCode !== "0") {
		return checkAgain(
			`Daraja refused the STK query (${query.ResponseCode}): ${query.ResponseDescription}`,
			STK_CALLBACK_VERIFY_DELAYS_MS[check.step],
		);
	}
	if (query.ResultCode !== "0") {
		if (!DARAJA_STK_FINAL_FAILURE_CODES.has(query.ResultCode)) {
			return checkAgain(
				`the STK query result is not final (${query.ResultCode}): ${query.ResultDesc}`,
				STK_CALLBACK_VERIFY_DELAYS_MS[check.step],
			);
		}
		await internalAdapter.updatePaymentAttemptStatusIfCurrent(
			prompt.id,
			[prompt.status],
			{
				status: prompt.status,
				last_error: providerResultError(
					context,
					{ provider: prompt.provider, network: prompt.network },
					"collect",
					providerResultCode(query.ResultCode),
					now(),
				),
				checked_at: now(),
			},
		);
		return { outcome: "unpaid" };
	}

	if (!window) return unresolved("its prompt has no expiry window");
	if (!isDarajaPullConfigured()) {
		return unresolved(
			"Daraja reports it paid, but Pull is not configured, so its M-PESA receipt cannot be found and the charge is not refunded",
		);
	}
	if (!(await isPaidReceiptKnown(stores, paid))) {
		return checkAgain(
			`Daraja reports it paid, but the M-PESA receipt of the payment that settled ${paid.id} was not identified by ${window.watch_until.toISOString()}; the charge is not refunded`,
		);
	}
	const paidPayer = await internalAdapter.findPaymentIntentPayer(paid.id);
	const receipts = await findStkPromptReceipts(stores, paid, {
		amount: prompt.amount,
		payerPhone: prompt.payer_identifier ?? paidPayer?.phone_number ?? "",
		sentFrom: prompt.created_at,
		expiresAt: window.expires_at,
	});
	if (receipts.length !== 1) {
		return checkAgain(
			receipts.length === 0
				? `Daraja reports it paid, but no M-PESA receipt matched it by ${window.watch_until.toISOString()}; the charge is not refunded`
				: `Daraja reports it paid and ${receipts.length} unmatched M-PESA receipts fit it (${receipts.map((receipt) => receipt.provider_transaction_id).join(", ")}); none is refunded automatically`,
		);
	}
	const charge = await bookStkPromptCharge(
		stores,
		paid,
		prompt,
		receipts[0]!.provider_transaction_id,
		{ apiVersion, requestId: `stk-prompt-check:${check.checkoutRequestId}` },
	);
	if (!charge) {
		return checkAgain(
			`Daraja reports it paid, but every M-PESA receipt that fit it was claimed elsewhere by ${window.watch_until.toISOString()}; the charge is not refunded`,
		);
	}
	await runStkDuplicateChargeEffects(
		context,
		charge,
		DARAJA_PROVIDER_ACCOUNT_ID,
	);
	return { outcome: "booked" };
};

const checkLateStkPrompt = async (
	prompt: Pick<
		PaymentAttemptRecord,
		"payment_intent_id" | "provider_reference"
	>,
	step: number,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	verifier: Pick<StkCallbackVerifier, "breakers" | "darajaAdapterFor">,
): Promise<LatePromptCheck> => {
	const paid = await internalAdapter.findPaymentIntentById(
		prompt.payment_intent_id,
	);
	const checkoutRequestId = prompt.provider_reference;
	if (!paid || checkoutRequestId === null) return { outcome: "settled" };
	return runOnRowClock(internalAdapter, paid.test_clock_id, () =>
		checkStkPromptCharge(
			{ checkoutRequestId, step },
			context,
			internalAdapter,
			adapter,
			apiVersion,
			verifier,
			paid,
		),
	);
};

export const lateStkPromptChecker =
	(
		context: PaymentContext,
		internalAdapter: InternalAdapter,
		adapter: DBAdapter,
		apiVersion: ApiVersion,
		verifier: Pick<StkCallbackVerifier, "breakers" | "darajaAdapterFor">,
	) =>
	(
		attempt: PaymentAttemptRecord,
		step: number,
	): Promise<LatePromptCheck | null> =>
		attempt.provider === DARAJA_PROVIDER_ID && attempt.flow === "PUSH_PROMPT"
			? checkLateStkPrompt(
					attempt,
					step,
					context,
					internalAdapter,
					adapter,
					apiVersion,
					verifier,
				)
			: Promise.resolve(null);

export const handleStkPromptChargeCheck = async (
	data: StkPromptChargeCheckJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	verifier: StkCallbackVerifier,
): Promise<LatePromptCheck["outcome"]> => {
	const prompt = await internalAdapter.findPaymentAttemptByProviderReference(
		"DARAJA",
		data.checkout_request_id,
	);
	if (!prompt) return "settled";
	const result = await checkLateStkPrompt(
		prompt,
		data.attempt,
		context,
		internalAdapter,
		adapter,
		apiVersion,
		verifier,
	);
	if (result.outcome === "rechecking") {
		await enqueueAttemptCheckJob(
			verifier.queues,
			{
				attempt_id: prompt.id,
				attempt: data.attempt + 1,
				network: prompt.network,
			},
			{ delay: result.delayMs },
		);
	}
	return result.outcome;
};

export const handlePaymentCallbackDurable = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	verifier?: StkCallbackVerifier,
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		data.payment_intent_id,
	);
	if (!paymentIntent) {
		throw new Error(`Payment intent ${data.payment_intent_id} not found`);
	}
	return runOnRowClock(internalAdapter, paymentIntent.test_clock_id, () =>
		settlePaymentCallback(
			data,
			context,
			internalAdapter,
			adapter,
			apiVersion,
			paymentIntent,
			verifier,
		),
	);
};

const comparablePhone = (phoneNumber: string | null | undefined) => {
	if (!phoneNumber) return null;
	try {
		return normalizePhoneNumber(phoneNumber);
	} catch {
		return null;
	}
};

const legacyCallbackJobSchema = z.object({ phone_number: z.string() });

// STRUCTURAL: callback jobs queued by earlier releases carry phone_number instead of phone_mismatch.
const legacyPhoneMismatch = (
	data: PaymentCallbackJobData,
	expectedPhone: string,
) => {
	const reported = comparablePhone(
		legacyCallbackJobSchema.safeParse(data).data?.phone_number,
	);
	const expected = comparablePhone(expectedPhone);
	return Boolean(reported && expected && reported !== expected);
};

const STK_CALLBACK_OUTAGE_RETRY_MS = 15 * 60_000;
const STK_CALLBACK_VERIFY_DELAYS_MS = [
	30_000,
	2 * 60_000,
	5 * 60_000,
	STK_CALLBACK_OUTAGE_RETRY_MS,
] as const;
const STK_CALLBACK_OUTAGE_LIMIT_MS = 24 * 60 * 60_000;
const STK_CALLBACK_BOUNDED_ATTEMPTS = STK_CALLBACK_VERIFY_DELAYS_MS.length + 1;
const STK_CALLBACK_OUTAGE_ATTEMPTS =
	STK_CALLBACK_BOUNDED_ATTEMPTS +
	Math.ceil(
		(STK_CALLBACK_OUTAGE_LIMIT_MS -
			STK_CALLBACK_VERIFY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)) /
			STK_CALLBACK_OUTAGE_RETRY_MS,
	);

const rescheduleStkCallbackVerification = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	queues: InternalQueues,
	paymentIntent: PaymentIntentResponse,
	outcome: PaymentVerificationOutcome,
	reason: string,
) => {
	emitPaymentProgress(context, PaymentProgress.VERIFIED, paymentIntent, {
		outcome,
	});
	const attempt = data.verification_attempt ?? 0;
	const nowMs = realClock.now().getTime();
	const startedAt = data.verification_started_at ?? nowMs;
	const outage = outcome === "unavailable";
	const delay =
		STK_CALLBACK_VERIFY_DELAYS_MS[attempt] ??
		(outage && nowMs - startedAt < STK_CALLBACK_OUTAGE_LIMIT_MS
			? STK_CALLBACK_OUTAGE_RETRY_MS
			: undefined);
	const fields = {
		payment: { paymentIntentId: data.payment_intent_id },
		provider: {
			provider: data.provider,
			providerEventId: data.provider_event_id,
			providerTransactionId: data.provider_transaction_id,
		},
		details: { reason, verificationAttempt: attempt },
	};
	if (delay === undefined) {
		context.logger.warn(
			"Dropping STK callback: Daraja never confirmed it with an STK query",
			fields,
		);
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.DROPPED,
			outcome_code: "verification_exhausted",
		});
		return;
	}
	await enqueuePaymentCallback(
		queues,
		{
			...data,
			verification_attempt: attempt + 1,
			verification_started_at: startedAt,
		},
		{ jobId: `cb-${data.provider_event_id}-v${attempt + 1}`, delay },
	);
	emitPaymentProgress(context, PaymentProgress.RETRY_SCHEDULED, paymentIntent, {
		attempt: attempt + 2,
		max_attempts: outage
			? STK_CALLBACK_OUTAGE_ATTEMPTS
			: STK_CALLBACK_BOUNDED_ATTEMPTS,
		next_attempt_at: new Date(nowMs + delay).toISOString(),
	});
};

const STK_RECEIPT_LEAD_SECONDS = 60;
const STK_RECEIPT_LAG_SECONDS = 10 * 60;

const lockBalanceCreditedStkReceipt = async (
	internalAdapter: InternalAdapter,
	paymentIntent: PaymentIntentResponse,
	paymentRegistry?: ProviderRegistry,
) => {
	const intentProvider =
		(await internalAdapter.findPaymentIntentPayer(paymentIntent.id))
			?.provider ?? "DARAJA";
	const receipts = await internalAdapter.findPaymentReceiptsByReference({
		provider: "DARAJA",
		payment_reference: stkAccountReference(paymentIntent),
		amount: quantizeToAmountStep(
			paymentIntent.amount,
			providerAmountStep(
				paymentRegistry?.router(),
				intentProvider,
				paymentIntent.currency,
			),
		),
		recorded_from: paymentIntent.created_at - STK_RECEIPT_LEAD_SECONDS,
		recorded_to: Math.floor(now().getTime() / 1000) + STK_RECEIPT_LAG_SECONDS,
	});
	for (const receipt of receipts) {
		if (
			!receipt.payment_intent_id ||
			stripPrefix(receipt.payment_intent_id) === stripPrefix(paymentIntent.id)
		) {
			continue;
		}
		const holder = await internalAdapter.findPaymentIntentById(
			receipt.payment_intent_id,
		);
		if (
			holder &&
			isBalanceFundingIntent(holder) &&
			!isDuplicateChargeIntent(holder)
		) {
			return internalAdapter.lockPaymentReceiptByProviderTransactionId(
				"DARAJA",
				receipt.provider_transaction_id,
			);
		}
	}
	return null;
};

const confirmStkCallbackWithDaraja = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	paymentIntent: PaymentIntentResponse,
	intentState: { provider: string; provider_transaction_id: string | null },
	verifier: StkCallbackVerifier,
): Promise<boolean> => {
	const success = data.result_code === 0;
	const secondPromptSuccess =
		success &&
		intentState.provider_transaction_id !== data.provider_transaction_id;
	if (
		(paymentIntent.status === PaymentIntentStatus.SUCCEEDED &&
			!secondPromptSuccess) ||
		(!success &&
			(paymentIntent.status === PaymentIntentStatus.FAILED ||
				paymentIntent.status === PaymentIntentStatus.CANCELED))
	) {
		return true;
	}

	const darajaAdapter = await resolveRowDarajaAdapter(
		verifier.darajaAdapterFor,
		paymentIntent.test_clock_id,
	);
	let queryResult: STKQueryResponse;
	try {
		queryResult = await callDarajaThroughBreaker(
			verifier.breakers,
			paymentIntent.test_clock_id,
			"collect.query",
			(signal) =>
				darajaAdapter.directClient.stkQuery(
					{ checkout_request_id: data.provider_transaction_id },
					{ signal },
				),
		);
	} catch (error) {
		await rescheduleStkCallbackVerification(
			data,
			context,
			verifier.queues,
			paymentIntent,
			"unavailable",
			error instanceof Error ? error.message : String(error),
		);
		return false;
	}

	if (queryResult.ResponseCode !== "0") {
		await rescheduleStkCallbackVerification(
			data,
			context,
			verifier.queues,
			paymentIntent,
			"refused",
			`STK query not accepted (${queryResult.ResponseCode}): ${queryResult.ResponseDescription}`,
		);
		return false;
	}

	const resultCode = queryResult.ResultCode;
	const darajaSucceeded = resultCode === "0";
	if (!darajaSucceeded && !DARAJA_STK_FINAL_FAILURE_CODES.has(resultCode)) {
		await rescheduleStkCallbackVerification(
			data,
			context,
			verifier.queues,
			paymentIntent,
			"pending",
			`STK query not final (${resultCode}): ${queryResult.ResultDesc}`,
		);
		return false;
	}

	emitPaymentProgress(context, PaymentProgress.VERIFIED, paymentIntent, {
		outcome: darajaSucceeded ? "succeeded" : "failed",
	});
	if (darajaSucceeded === success) return true;

	context.logger.warn(
		success
			? `STK callback claims success but Daraja reports ${resultCode}`
			: "STK callback claims failure but Daraja reports success",
		{
			payment: { paymentIntentId: paymentIntent.id },
			provider: {
				provider: data.provider,
				providerEventId: data.provider_event_id,
				providerTransactionId: data.provider_transaction_id,
			},
		},
	);
	await recordCallbackOutcome(context, data.provider_callback_id, {
		outcome: ProviderCallbackOutcome.REFUSED,
		outcome_code: "provider_disagrees",
	});
	await enqueueProviderPaymentResult(verifier.queues, {
		provider: data.provider,
		provider_account_id: data.provider_account_id,
		payment_intent_id: data.payment_intent_id,
		provider_transaction_id: data.provider_transaction_id,
		result_code: darajaSucceeded ? 0 : providerResultCode(resultCode),
		result_description: queryResult.ResultDesc,
		amount: quantizeToAmountStep(
			paymentIntent.amount,
			providerAmountStep(
				context.paymentRegistry?.router(),
				intentState.provider,
				paymentIntent.currency,
			),
		),
		provider_payload: { ...queryResult },
	});
	return false;
};

const settlePaymentCallback = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	paymentIntent: PaymentIntentResponse,
	verifier?: StkCallbackVerifier,
) => {
	const intentState = await readIntentProviderState(
		internalAdapter,
		paymentIntent.id,
	);
	const success = data.result_code === 0;
	const merchantRequestIdSchema = z
		.object({ merchant_request_id: z.string().min(1) })
		.safeParse(intentState.provider_metadata);
	const merchantRequestId =
		data.merchant_request_id ??
		(merchantRequestIdSchema.success
			? merchantRequestIdSchema.data.merchant_request_id
			: undefined);

	if (
		success &&
		!isCallbackAmountAcceptable(
			paymentIntent.amount,
			data.amount,
			providerAmountStep(
				context.paymentRegistry?.router(),
				intentState.provider,
				paymentIntent.currency,
			),
		)
	) {
		context.logger.warn(
			"Refusing to settle STK callback: reported amount is missing or does not match the requested amount",
			{
				payment: { paymentIntentId: paymentIntent.id },
				amountMismatch: {
					reported: data.amount,
					expected: paymentIntent.amount,
				},
			},
		);
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.REFUSED,
			outcome_code: "amount_mismatch",
		});
		return;
	}

	if (
		success &&
		(data.phone_mismatch ?? legacyPhoneMismatch(data, intentState.phone_number))
	) {
		context.logger.warn(
			"Refusing to settle STK callback: reported phone number does not match the payment intent",
			{ payment: { paymentIntentId: paymentIntent.id } },
		);
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.REFUSED,
			outcome_code: "phone_mismatch",
		});
		return;
	}

	if (data.verify_with_provider) {
		if (!verifier) {
			throw new Error(
				`STK callback for ${data.payment_intent_id} needs Daraja verification but the worker has no Daraja client`,
			);
		}
		if (
			!(await confirmStkCallbackWithDaraja(
				data,
				context,
				paymentIntent,
				intentState,
				verifier,
			))
		) {
			return;
		}
	}

	const rawPayload = await storedProviderPayload(
		internalAdapter,
		data.provider_callback_id,
		{
			checkout_request_id: data.provider_transaction_id,
			merchant_request_id: data.merchant_request_id,
			provider_receipt_number: data.provider_receipt_number,
			result_code: data.result_code,
			result_desc: data.result_description,
		},
	);

	if (success) {
		const paymentIntentSucceeded = await (async () => {
			try {
				return await atomicStateChange(adapter, internalAdapter, {
					requireTransaction: true,
					execute: async () => {
						const paybillReceipt = data.provider_receipt_number
							? await internalAdapter.lockPaymentReceiptByProviderTransactionId(
									"DARAJA",
									data.provider_receipt_number,
								)
							: await lockBalanceCreditedStkReceipt(
									internalAdapter,
									paymentIntent,
									context.paymentRegistry,
								);
						if (paymentIntent.invoice_id) {
							await internalAdapter.lockInvoiceWithOwners(
								paymentIntent.invoice_id,
							);
						} else {
							await internalAdapter.lockCustomer(paymentIntent.customer_id);
						}
						await internalAdapter.lockPaymentIntent(data.payment_intent_id);
						const providerEvent =
							await internalAdapter.createProviderEventRecord({
								provider: data.provider,
								provider_account_id: data.provider_account_id,
								event_id: data.provider_event_id,
								event_type: "stk.callback",
								payment_intent_id: data.payment_intent_id,
								raw_payload: rawPayload,
								payload_hash: data.provider_event_payload_hash,
								status: ProviderEventRecordStatus.PROCESSING,
							});

						// Trade-off: this reads the callback's unconfirmed receipt only to refuse a second capture; it stores and claims nothing.
						const receiptHolder = paybillReceipt?.payment_intent_id ?? null;
						if (
							paybillReceipt &&
							receiptHolder &&
							stripPrefix(receiptHolder) !==
								stripPrefix(data.payment_intent_id) &&
							!(await isBookedStkDuplicateCharge(
								internalAdapter,
								receiptHolder,
								{
									paymentIntentId: data.payment_intent_id,
									receiptNumber: paybillReceipt.provider_transaction_id,
								},
							))
						) {
							await internalAdapter.updateProviderEventRecord(
								providerEvent.id,
								{
									status: ProviderEventRecordStatus.IGNORED,
									processed_at: realClock.now(),
								},
							);
							const balanceApplication = paymentIntent.invoice_id
								? await applyBalanceToInvoice(
										internalAdapter,
										adapter,
										{
											invoiceId: paymentIntent.invoice_id,
											onPaymentInProgress: "skip",
										},
										{
											apiVersion,
											requestId: `cb:${data.provider_transaction_id}`,
										},
									)
								: null;
							const reconciliation = await flagStkReconciliation(
								internalAdapter,
								adapter,
								paymentIntent,
								{
									receiptNumber: paybillReceipt.provider_transaction_id,
									holderPaymentIntentId: receiptHolder,
									sameMoney:
										data.provider_receipt_number ===
										paybillReceipt.provider_transaction_id,
								},
								{
									apiVersion,
									requestId: `cb:${data.provider_transaction_id}`,
								},
							);
							return {
								paymentIntent: null,
								providerEvent,
								invoicePayment: null,
								receiptHolder,
								balanceApplication,
								reconciliation,
								duplicateCharge: null,
							};
						}

						let transitioned =
							await internalAdapter.updatePaymentIntentStatusIfCurrent(
								data.payment_intent_id,
								PAYMENT_SUCCEEDED_SOURCES,
								{
									status: PaymentIntentStatus.SUCCEEDED,
									completed_at: now(),
								},
							);

						let invoicePayment: InvoicePaymentOutcome = null;
						if (!transitioned) {
							const duplicateCharge =
								data.provider_receipt_number && data.amount !== undefined
									? await bookStkDuplicateCharge(
											{
												adapter,
												internalAdapter,
												internalQueues: context.internalQueues,
												paymentRegistry: context.paymentRegistry,
											},
											{
												paymentIntentId: data.payment_intent_id,
												checkoutRequestId: data.provider_transaction_id,
												receiptNumber: data.provider_receipt_number,
												amount: data.amount,
												receipt: paybillReceipt,
												receiptVerified: Boolean(data.receipt_verified),
											},
											{
												apiVersion,
												requestId: `cb:${data.provider_transaction_id}`,
											},
										)
									: null;
							await internalAdapter.updateProviderEventRecord(
								providerEvent.id,
								{
									status: duplicateCharge
										? ProviderEventRecordStatus.PROCESSED
										: ProviderEventRecordStatus.IGNORED,
									processed_at: realClock.now(),
								},
							);
							if (duplicateCharge) {
								return {
									paymentIntent: null,
									providerEvent,
									invoicePayment: null,
									receiptHolder: null,
									balanceApplication: null,
									reconciliation: null,
									duplicateCharge,
								};
							}
						} else {
							const settledAt = realClock.now();
							const settledAttempt = await settleStkAttempt(
								{
									adapter,
									internalAdapter,
									paymentRegistry: context.paymentRegistry,
								},
								transitioned,
								data.provider_transaction_id,
								{ result: stkResultMetadata(data, merchantRequestId) },
							);
							transitioned =
								(await internalAdapter.findPaymentIntentById(
									data.payment_intent_id,
								)) ?? transitioned;
							await recordStkPaymentTransaction(
								internalAdapter,
								paymentIntent,
								data.provider_transaction_id,
								{ apiVersion, requestId: `cb:${data.provider_transaction_id}` },
							);
							const { clearingAmount } = await postPaymentCapture(
								adapter,
								internalAdapter,
								context,
								paymentIntent,
								settledAt,
							);
							let claimedReceiptId: string | null = null;
							if (
								paybillReceipt &&
								data.receipt_verified &&
								!paybillReceipt.payment_intent_id &&
								!paybillReceipt.matched_invoice_id
							) {
								const linked = await internalAdapter.claimPaymentReceipt(
									paybillReceipt.id,
									transitioned.id,
									settledAt,
								);
								if (linked) {
									claimedReceiptId = linked.id;
								}
							}
							await recordIntentReceiptAllocation(adapter, {
								paymentIntentId: transitioned.id,
								receiptId: claimedReceiptId,
								attemptId: settledAttempt?.id ?? null,
								amount: clearingAmount,
								currency: transitioned.currency,
								settledAt,
							});
							invoicePayment = await applySucceededPaymentToInvoice(
								internalAdapter,
								transitioned,
								{
									apiVersion,
									requestId: `cb:${data.provider_transaction_id}`,
									refundUnapplied: true,
									paymentRegistry: context.paymentRegistry,
								},
							);
						}

						return {
							paymentIntent: transitioned,
							providerEvent,
							invoicePayment,
							receiptHolder: null,
							balanceApplication: null,
							reconciliation: null,
							duplicateCharge: null,
						};
					},
					event: (result) =>
						result.paymentIntent
							? {
									type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
									data: { payment_intent: result.paymentIntent },
									object_type: "payment_intent",
									object_id: data.payment_intent_id,
									api_version: apiVersion,
									request_id: `cb:${data.provider_transaction_id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_INTENT_SUCCEEDED,
										data.payment_intent_id,
									),
								}
							: result.reconciliation
								? {
										type: EventsEnum.PAYMENT_INTENT_REQUIRES_RECONCILIATION,
										data: result.reconciliation.event,
										object_type: "payment_intent",
										object_id: data.payment_intent_id,
										api_version: apiVersion,
										request_id: `cb:${data.provider_transaction_id}`,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.PAYMENT_INTENT_REQUIRES_RECONCILIATION,
											data.payment_intent_id,
										),
									}
								: null,
					afterEvent: async ({ result, event }) => {
						if (!result.paymentIntent) return;

						await internalAdapter.updateProviderEventRecord(
							result.providerEvent.id,
							{
								status: ProviderEventRecordStatus.PROCESSED,
								processed_at: realClock.now(),
							},
						);

						await internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.SYSTEM,
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							changes: {
								before: paymentIntent,
								after: result.paymentIntent,
							},
							api_version: event.api_version,
							metadata: {
								request_id: `cb:${data.provider_transaction_id}`,
							},
						});
					},
				});
			} catch (error) {
				if (
					violatesConstraint(error, "provider_event_records_provider_event_idx")
				) {
					return {
						result: {
							paymentIntent: null,
							providerEvent: null,
							invoicePayment: null,
							receiptHolder: null,
							balanceApplication: null,
							reconciliation: null,
							duplicateCharge: null,
						},
						event: null,
					};
				}
				throw error;
			}
		})();

		const {
			receiptHolder,
			balanceApplication,
			reconciliation,
			duplicateCharge,
		} = paymentIntentSucceeded.result;
		if (receiptHolder) {
			context.logger.error(
				new Error(
					`STK payment ${data.payment_intent_id} succeeded with M-PESA receipt ${data.provider_receipt_number}, which payment intent ${receiptHolder} already recorded; the STK payment was not captured again`,
				),
				{
					details: {
						operation: "stk_receipt_already_recorded",
						paymentIntentId: data.payment_intent_id,
						receiptHolder,
					},
				},
			);
		}
		if (balanceApplication) {
			await runCustomerBalanceEffects(context, {
				events: balanceApplication.events,
				applications: [balanceApplication],
			});
		}
		if (reconciliation?.movement) {
			await runCustomerBalanceEffects(context, {
				event: reconciliation.movement.event,
			});
		}
		const newlySucceededPaymentIntent =
			paymentIntentSucceeded.result.paymentIntent;
		const callbackReceipt = data.provider_receipt_number;
		const bookedDuplicate =
			!duplicateCharge &&
			!newlySucceededPaymentIntent &&
			!receiptHolder &&
			callbackReceipt
				? await findBookedStkDuplicateCharge(internalAdapter, {
						paymentIntentId: data.payment_intent_id,
						receiptNumber: callbackReceipt,
					})
				: null;
		if (
			data.provider_receipt_number &&
			!receiptHolder &&
			(data.receipt_verified || bookedDuplicate)
		) {
			const receiptNumber = data.provider_receipt_number;
			await runWithTransaction(
				adapter,
				async () => {
					const receipt =
						await internalAdapter.lockPaymentReceiptByProviderTransactionId(
							"DARAJA",
							receiptNumber,
						);
					if (
						!receipt ||
						receipt.payment_intent_id ||
						receipt.matched_invoice_id ||
						(bookedDuplicate && !isClaimableReceipt(receipt))
					) {
						return;
					}
					const succeeded = bookedDuplicate
						? null
						: await internalAdapter.findPaymentIntentById(
								data.payment_intent_id,
							);
					const succeededState = succeeded
						? await readIntentProviderState(internalAdapter, succeeded.id)
						: null;
					const ownerId =
						bookedDuplicate?.id ??
						(succeeded?.status === PaymentIntentStatus.SUCCEEDED &&
						succeededState?.provider_transaction_id ===
							data.provider_transaction_id
							? data.payment_intent_id
							: null);
					if (!ownerId) return;
					const linked = await internalAdapter.claimPaymentReceipt(
						receipt.id,
						ownerId,
					);
					if (!linked) return;
					if (!bookedDuplicate) {
						await adoptReceiptAsTransactionReference(
							internalAdapter,
							data.payment_intent_id,
							receiptNumber,
						);
					}
					await announceLinkedPaymentReceipt(
						{
							internalAdapter,
							internalQueues: context.internalQueues,
							paymentRegistry: context.paymentRegistry,
						},
						linked,
						{
							apiVersion,
							requestId: `cb:${data.provider_transaction_id}`,
						},
					);
				},
				{ requireTransaction: true },
			);
		}
		if (duplicateCharge) {
			await recordCallbackOutcome(context, data.provider_callback_id, {
				outcome: ProviderCallbackOutcome.PROCESSED,
				outcome_code: "duplicate_charge_refunded",
				payment_intent_id: duplicateCharge.paymentIntent.id,
				provider_event_record_id:
					paymentIntentSucceeded.result.providerEvent?.id,
				receipt_number: data.provider_receipt_number,
				amount: data.amount,
			});
			await runStkDuplicateChargeEffects(
				context,
				duplicateCharge,
				data.provider_account_id,
			);
		} else if (bookedDuplicate && callbackReceipt) {
			const providerEvent = await internalAdapter.findProviderEventRecord(
				data.provider,
				data.provider_account_id,
				data.provider_event_id,
			);
			await recordCallbackOutcome(context, data.provider_callback_id, {
				outcome: ProviderCallbackOutcome.PROCESSED,
				outcome_code: "duplicate_charge_refunded",
				payment_intent_id: bookedDuplicate.id,
				provider_event_record_id: providerEvent?.id,
				receipt_number: data.provider_receipt_number,
				amount: data.amount,
			});
			await resumeReceiptRefund(
				context,
				internalAdapter,
				callbackReceipt,
				data.provider_account_id,
			);
		} else if (!newlySucceededPaymentIntent) {
			await recordCallbackOutcome(context, data.provider_callback_id, {
				outcome: ProviderCallbackOutcome.DUPLICATE,
				payment_intent_id: data.payment_intent_id,
			});
			const currentPaymentIntent = await internalAdapter.findPaymentIntentById(
				data.payment_intent_id,
			);
			if (currentPaymentIntent?.status !== PaymentIntentStatus.SUCCEEDED) {
				return;
			}
			const currentState = await readIntentProviderState(
				internalAdapter,
				currentPaymentIntent.id,
			);
			if (
				data.receipt_verified &&
				data.provider_receipt_number &&
				!stkReceiptNumber({
					provider_metadata: currentState.provider_metadata,
				}) &&
				currentState.provider_transaction_id === data.provider_transaction_id
			) {
				await storeVerifiedStkReceipt(
					context,
					internalAdapter,
					adapter,
					currentPaymentIntent,
					data.provider_receipt_number,
					apiVersion,
					`cb:${data.provider_transaction_id}`,
				);
			}
			await resumeAutomaticRefund(
				context,
				internalAdapter,
				data.payment_intent_id,
				data.provider_account_id,
			);
			const invoicePayment = await runWithTransaction(
				adapter,
				() =>
					applySucceededPaymentToInvoice(
						internalAdapter,
						currentPaymentIntent,
						{
							apiVersion,
							requestId: `cb:${data.provider_transaction_id}`,
							refundUnapplied: false,
							paymentRegistry: context.paymentRegistry,
						},
					),
				{ requireTransaction: true },
			);
			await runInvoicePaymentEffects(
				context,
				invoicePayment,
				data.provider_account_id,
			);
		} else {
			await recordCallbackOutcome(context, data.provider_callback_id, {
				outcome: ProviderCallbackOutcome.PROCESSED,
				payment_intent_id: data.payment_intent_id,
				provider_event_record_id:
					paymentIntentSucceeded.result.providerEvent?.id,
				receipt_number: data.provider_receipt_number,
				amount: data.amount,
			});
			await runWorkerPostCommitEffects(
				context,
				paymentIntentSucceeded.event,
				"payment_intent.succeeded",
				async () => {
					emitEvent(context, {
						type: "payment_intent.succeeded",
						data: buildEventData({
							domain: "payment_intent",
							action: "succeeded",
							resource: newlySucceededPaymentIntent,
							apiEvent: getWorkerApiEventMeta(paymentIntentSucceeded.event),
						}),
					});
				},
			);
			await runInvoicePaymentEffects(
				context,
				paymentIntentSucceeded.result.invoicePayment,
				data.provider_account_id,
			);
		}
		await startStkReceiptVerification(context, internalAdapter, verifier, data);
		const settled = await internalAdapter.findPaymentIntentById(
			data.payment_intent_id,
		);
		const settledState = settled
			? await readIntentProviderState(internalAdapter, settled.id)
			: null;
		const promptQueues = verifier?.queues ?? context.internalQueues;
		if (
			promptQueues &&
			settled &&
			settledState?.provider_transaction_id === data.provider_transaction_id
		) {
			await scheduleStkPromptChargeChecks(
				{
					adapter,
					internalAdapter,
					internalQueues: promptQueues,
					paymentRegistry: context.paymentRegistry,
				},
				settled,
				data.provider_account_id,
			);
		}
		await completePaymentMethodConfirmation(
			{ context },
			data.payment_intent_id,
		);

		await settleCheckoutForPaidIntent(
			context,
			internalAdapter,
			adapter,
			paymentIntent,
			{
				apiVersion,
				requestId: `cb:${data.provider_transaction_id}`,
				providerAccountId: data.provider_account_id,
				provider: data.provider,
			},
		);
	} else {
		const paymentError = providerResultError(
			context,
			{ provider: data.provider },
			"collect",
			data.result_code,
			realClock.now(),
		);
		const paymentIntentFailed = await (async () => {
			try {
				return await atomicStateChange(adapter, internalAdapter, {
					execute: async () => {
						if (paymentIntent.invoice_id) {
							await internalAdapter.lockInvoiceWithOwners(
								paymentIntent.invoice_id,
							);
						}
						await internalAdapter.lockPaymentIntent(data.payment_intent_id);
						const providerEvent =
							await internalAdapter.createProviderEventRecord({
								provider: data.provider,
								provider_account_id: data.provider_account_id,
								event_id: data.provider_event_id,
								event_type: "stk.callback",
								payment_intent_id: data.payment_intent_id,
								raw_payload: rawPayload,
								payload_hash: data.provider_event_payload_hash,
								status: ProviderEventRecordStatus.PROCESSING,
							});

						const round = await readAttemptRound(
							internalAdapter,
							data.payment_intent_id,
							{ lock: true },
						);
						const namedAttempt = data.provider_transaction_id
							? round.attempts.find(
									(attempt) =>
										stkAttemptReference(attempt) ===
										data.provider_transaction_id,
								)
							: undefined;
						const hasLiveAttempt = round.attempts.some(isLivePaymentAttempt);
						const staleFailure =
							(namedAttempt !== undefined &&
								!isLivePaymentAttempt(namedAttempt)) ||
							(namedAttempt === undefined &&
								hasLiveAttempt &&
								!round.attempts.some(
									(attempt) =>
										isLivePaymentAttempt(attempt) &&
										stkAttemptReference(attempt) === null,
								));

						let transitioned = staleFailure
							? null
							: await internalAdapter.updatePaymentIntentStatusIfCurrent(
									data.payment_intent_id,
									ATTEMPT_FAILED_SOURCES,
									{
										status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
									},
								);

						let invoiceFailure: InvoicePaymentFailure | null = null;
						let attemptId: string | null = null;
						if (!transitioned) {
							await internalAdapter.updateProviderEventRecord(
								providerEvent.id,
								{
									status: ProviderEventRecordStatus.IGNORED,
									processed_at: realClock.now(),
								},
							);
						} else {
							const failedAttempt = await failStkAttempt(
								{ adapter, internalAdapter },
								transitioned,
								data.provider_transaction_id,
								{
									lastError: paymentError,
									result: stkResultMetadata(data, merchantRequestId),
								},
							);
							transitioned =
								(await internalAdapter.findPaymentIntentById(
									data.payment_intent_id,
								)) ?? transitioned;
							attemptId =
								failedAttempt?.id ?? transitioned.latest_attempt?.id ?? null;
							invoiceFailure = await recordInvoicePaymentFailure(
								internalAdapter,
								transitioned,
								{
									apiVersion,
									requestId: `cb:${data.provider_transaction_id}`,
									attemptId,
									error: {
										code: paymentError.code,
										message: paymentError.message,
									},
									dunning: dunningPolicyOf(context),
								},
							);
						}

						return {
							paymentIntent: transitioned,
							providerEvent,
							invoiceFailure,
							attemptId,
						};
					},
					event: (result) =>
						result.paymentIntent
							? {
									type: EventsEnum.PAYMENT_INTENT_FAILED,
									data: {
										payment_intent: result.paymentIntent,
										error: paymentError,
									},
									object_type: "payment_intent",
									object_id: data.payment_intent_id,
									api_version: apiVersion,
									request_id: `cb:${data.provider_transaction_id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_INTENT_FAILED,
										`${data.payment_intent_id}:${result.attemptId ?? data.provider_transaction_id}`,
									),
								}
							: null,
					afterEvent: async ({ result, event }) => {
						if (!result.paymentIntent) return;

						await internalAdapter.updateProviderEventRecord(
							result.providerEvent.id,
							{
								status: ProviderEventRecordStatus.PROCESSED,
								processed_at: realClock.now(),
							},
						);

						await internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.SYSTEM,
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							changes: {
								before: paymentIntent,
								after: result.paymentIntent,
							},
							api_version: event.api_version,
							metadata: {
								request_id: `cb:${data.provider_transaction_id}`,
							},
						});
					},
				});
			} catch (error) {
				if (
					violatesConstraint(error, "provider_event_records_provider_event_idx")
				) {
					return {
						result: {
							paymentIntent: null,
							providerEvent: null,
							invoiceFailure: null,
							attemptId: null,
						},
						event: null,
					};
				}
				throw error;
			}
		})();

		if (!paymentIntentFailed.result.paymentIntent) {
			await recordCallbackOutcome(context, data.provider_callback_id, {
				outcome: ProviderCallbackOutcome.DUPLICATE,
				payment_intent_id: data.payment_intent_id,
			});
			return;
		}
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: ProviderCallbackOutcome.PROCESSED,
			payment_intent_id: data.payment_intent_id,
			provider_event_record_id: paymentIntentFailed.result.providerEvent?.id,
		});

		await runWorkerPostCommitEffects(
			context,
			paymentIntentFailed.event,
			"payment_intent.failed",
			async () => {
				const failedPaymentIntent = paymentIntentFailed.result.paymentIntent!;

				emitEvent(context, {
					type: "payment_intent.failed",
					data: buildEventData({
						domain: "payment_intent",
						action: "failed",
						outcome: "failed",
						resource: failedPaymentIntent,
						apiEvent: getWorkerApiEventMeta(paymentIntentFailed.event),
						error: {
							name: "ProviderError",
							message: paymentError.message,
							code: paymentError.code,
							statusCode: 402,
						},
					}),
				});
			},
		);
		await runInvoicePaymentFailureEffects(
			context,
			paymentIntentFailed.result.invoiceFailure,
		);
	}
};

export const handlePaymentCallback = async (
	data: PaymentCallbackJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	verifier: StkCallbackVerifier,
) =>
	withDuplicateWorkGuard(
		{
			redis: context.options.redis,
			key: `coord:payment:callback:${data.provider}:${data.provider_event_id}`,
			ttlMs: 30_000,
			logger: context.logger,
			runWhenContended: true,
			fields: {
				provider: {
					provider: data.provider,
					providerEventId: data.provider_event_id,
					providerTransactionId: data.provider_transaction_id,
					providerAccountId: data.provider_account_id,
					callbackType: "stk.callback",
				},
				payment: {
					paymentIntentId: data.payment_intent_id,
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
			handlePaymentCallbackDurable(
				data,
				context,
				internalAdapter,
				adapter,
				apiVersion,
				verifier,
			),
	);

const handlePaymentStatusCheckDurable = async (
	data: PaymentStatusCheckJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
) => {
	const paymentIntent = await internalAdapter.findPaymentIntentById(
		data.payment_intent_id,
	);
	if (!paymentIntent) return;
	const darajaAdapter = await resolveRowDarajaAdapter(
		darajaAdapterFor,
		paymentIntent.test_clock_id,
	);
	return runOnRowClock(internalAdapter, paymentIntent.test_clock_id, () =>
		checkPaymentStatus(
			data,
			context,
			internalAdapter,
			queues,
			breakers,
			darajaAdapter,
			paymentIntent,
		),
	);
};

const checkPaymentStatus = async (
	data: PaymentStatusCheckJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaAdapter: DarajaAdapter,
	paymentIntent: PaymentIntentResponse,
) => {
	if (["SUCCEEDED", "CANCELED", "FAILED"].includes(paymentIntent.status)) {
		return;
	}
	const statusCheckPayer = await internalAdapter.findPaymentIntentPayer(
		paymentIntent.id,
	);
	const round = await readAttemptRound(internalAdapter, data.payment_intent_id);
	const recorded =
		data.merchant_request_id &&
		stkSendPhase(round, data.initiation_attempt) !== "prompt_stored"
			? await recordStkPrompt(
					context,
					internalAdapter,
					data.payment_intent_id,
					data.initiation_attempt,
					{
						checkoutRequestId: data.provider_transaction_id,
						merchantRequestId: data.merchant_request_id,
					},
					data.phone_number ?? statusCheckPayer?.phone_number ?? "",
				)
			: null;
	if (
		recorded === "superseded" ||
		data.initiation_attempt !== currentPromptRound(round)
	) {
		return;
	}

	const recordFinalStatusCheckIssue = async (lastError: PaymentError) => {
		await noteLiveStkAttempt(
			{ adapter: context.adapter, internalAdapter },
			data.payment_intent_id,
			{ last_error: lastError },
		);
	};
	const emitVerified = (outcome: PaymentVerificationOutcome) =>
		emitPaymentProgress(context, PaymentProgress.VERIFIED, paymentIntent, {
			outcome,
		});

	try {
		const queryResult = await callDarajaThroughBreaker(
			breakers,
			paymentIntent.test_clock_id,
			"collect.query",
			(signal) =>
				darajaAdapter.directClient.stkQuery(
					{ checkout_request_id: data.provider_transaction_id },
					{ signal },
				),
		);
		const responseCode = queryResult.ResponseCode;
		const resultCode = queryResult.ResultCode;

		if (responseCode !== "0") {
			emitVerified("unavailable");
			const retried = await reschedulePaymentStatusCheck(
				context,
				internalAdapter,
				queues,
				data,
				paymentIntent,
			);

			if (!retried) {
				await recordFinalStatusCheckIssue(
					responseCode
						? providerResultError(
								context,
								{ provider: data.provider },
								"collect",
								responseCode,
								realClock.now(),
							)
						: paymentErrorForOwner(
								context.paymentRegistry,
								{ provider: data.provider },
								"payment_status_unknown",
								realClock.now(),
							),
				);
			}
			return;
		}

		const amountStep = providerAmountStep(
			context.paymentRegistry?.router(),
			statusCheckPayer?.provider ?? data.provider,
			paymentIntent.currency,
		);
		if (resultCode === "0") {
			emitVerified("succeeded");
			await enqueueProviderPaymentResult(queues, {
				provider: data.provider,
				provider_account_id: data.provider_account_id,
				payment_intent_id: data.payment_intent_id,
				provider_transaction_id: data.provider_transaction_id,
				result_code: 0,
				result_description: queryResult.ResultDesc,
				amount: quantizeToAmountStep(paymentIntent.amount, amountStep),
				provider_payload: queryResult as unknown as Record<string, unknown>,
			});
			return;
		}

		if (DARAJA_STK_FINAL_FAILURE_CODES.has(resultCode)) {
			emitVerified("failed");
			await enqueueProviderPaymentResult(queues, {
				provider: data.provider,
				provider_account_id: data.provider_account_id,
				payment_intent_id: data.payment_intent_id,
				provider_transaction_id: data.provider_transaction_id,
				result_code: providerResultCode(resultCode),
				result_description: queryResult.ResultDesc,
				amount: quantizeToAmountStep(paymentIntent.amount, amountStep),
				provider_payload: queryResult as unknown as Record<string, unknown>,
			});
			return;
		}

		emitVerified("pending");
		const retried = await reschedulePaymentStatusCheck(
			context,
			internalAdapter,
			queues,
			data,
			paymentIntent,
		);
		if (!retried) {
			await recordFinalStatusCheckIssue(
				paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: data.provider },
					"payment_status_unknown",
					realClock.now(),
					resultCode || null,
				),
			);
		}
	} catch (error) {
		emitVerified("unavailable");
		const retried = await reschedulePaymentStatusCheck(
			context,
			internalAdapter,
			queues,
			data,
			paymentIntent,
		);

		if (!retried) {
			await recordFinalStatusCheckIssue(
				paymentErrorFromCause(
					context,
					{ provider: data.provider },
					error,
					realClock.now(),
					"payment_status_unknown",
				),
			);
		}
	}
};

export const handlePaymentStatusCheck = async (
	data: PaymentStatusCheckJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	breakers: ProviderCircuitBreakers,
	darajaAdapterFor: DarajaAdapterResolver,
) =>
	withDuplicateWorkGuard(
		{
			redis: context.options.redis,
			key: `coord:payment:status_check:${data.provider}:${data.provider_transaction_id}`,
			ttlMs: 25_000,
			logger: context.logger,
			skipReason: "status_check_already_in_progress",
			fields: {
				provider: {
					provider: data.provider,
					providerTransactionId: data.provider_transaction_id,
					providerAccountId: data.provider_account_id,
				},
				payment: {
					paymentIntentId: data.payment_intent_id,
				},
				queue: {
					queueName: "payment",
					workerName: "payment-worker",
				},
				details: {
					coordinationMode: "best_effort",
					correctnessBoundary: "database",
					attempt: data.attempt,
				},
			},
		},
		() =>
			handlePaymentStatusCheckDurable(
				data,
				context,
				internalAdapter,
				queues,
				breakers,
				darajaAdapterFor,
			),
	);

export const resolveUnconfirmedPaymentInitiations = async (
	context: Pick<PaymentContext, "logger" | "adapter"> &
		Partial<Pick<PaymentContext, "paymentRegistry">>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	options: { before: Date; limit: number },
) => {
	const intents = await internalAdapter.findUnconfirmedPaymentInitiations(
		options.before,
		options.limit,
	);
	let resolved = 0;
	for (const intent of intents) {
		const round = await readAttemptRound(internalAdapter, intent.id);
		const intentProvider =
			round.latest?.provider ??
			(await internalAdapter.findPaymentIntentPayer(intent.id))?.provider ??
			"DARAJA";
		resolved++;
		await enqueueProviderPaymentResult(queues, {
			provider: intentProvider,
			provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
			payment_intent_id: intent.id,
			provider_transaction_id: "",
			result_code: -1,
			result_description:
				"M-PESA never confirmed an STK prompt for this payment attempt.",
			amount: quantizeToAmountStep(
				intent.amount,
				providerAmountStep(
					context.paymentRegistry?.router(),
					intentProvider,
					intent.currency,
				),
			),
			provider_payload: {
				payment_intent_id: intent.id,
				initiation_attempt: currentPromptRound(round) ?? null,
			},
		});
	}
	return { resolved };
};

export const handlePaymentStatusPoll = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	options: {
		paymentRegistry: ProviderRegistry;
		staleBefore: Date;
		limit: number;
		onError: (paymentIntentId: string, error: Error) => void;
	},
) => {
	const candidates = await internalAdapter.findStalePaymentIntents(
		options.staleBefore,
		options.limit,
	);

	let polled = 0;
	let errored = 0;
	const checked: string[] = [];
	for (const intent of candidates) {
		const intentState = await readIntentProviderState(
			internalAdapter,
			intent.id,
		);
		if (!options.paymentRegistry.has(intentState.provider)) continue;
		checked.push(intent.id);
		const enqueueResult = (
			state: NormalizedTransactionState,
			resultCode: number | string,
			description: string,
		) =>
			enqueueProviderPaymentResult(queues, {
				provider: intentState.provider,
				provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
				payment_intent_id: intent.id,
				provider_transaction_id:
					state.providerReference ?? intentState.provider_transaction_id ?? "",
				result_code: resultCode,
				result_description: description,
				amount: quantizeToAmountStep(
					intent.amount,
					providerAmountStep(
						options.paymentRegistry?.router(),
						intentState.provider,
						intent.currency,
					),
				),
				provider_payload: state.raw as Record<string, unknown>,
			});
		try {
			const adapter = options.paymentRegistry.adapter(intentState.provider);
			const sweepOptions: Parameters<typeof sweepIntent>[1] = {
				onConfirmed: ({ state }) =>
					enqueueResult(
						state,
						0,
						"Recovered via provider status query (status_poll sweep).",
					),
				onFailed: async ({ state }) => {
					if (intent.status === PaymentIntentStatus.CANCELED) return;
					const parsedRaw = z
						.object({ ResultCode: z.union([z.string(), z.number()]) })
						.safeParse(state.raw);
					const resultCode = parsedRaw.success
						? providerResultCode(String(parsedRaw.data.ResultCode))
						: -1;
					await enqueueResult(
						state,
						resultCode === 0 || resultCode === "" ? -1 : resultCode,
						"Failed per provider status query (status_poll sweep).",
					);
				},
			};
			if (isDarajaAdapter(adapter)) {
				sweepOptions.queryStatus = async (providerReference: string) => {
					const response = await adapter.directClient.stkQuery(
						{ checkout_request_id: providerReference },
						{ signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS) },
					);
					return {
						status: mapStkQueryResult(response),
						providerReference: response.CheckoutRequestID ?? providerReference,
						amount: null,
						raw: response,
					};
				};
			}
			const outcome = await sweepIntent(
				{
					id: intent.id,
					provider_transaction_id: intentState.provider_transaction_id,
				},
				sweepOptions,
			);
			if (outcome.polled) polled++;
		} catch (error) {
			errored++;
			options.onError(
				intent.id,
				error instanceof Error ? error : new Error(String(error)),
			);
		}
	}
	await internalAdapter.markPaymentIntentsStatusChecked(checked);

	return { candidates: candidates.length, polled, errored };
};

const FULFILLMENT_SWEEP_BATCH_LIMIT = 100;
const FULFILLMENT_STALE_MS = 15 * 60_000;
const MAX_FULFILLMENT_PENDING_MS = 30 * 24 * 60 * 60_000;

const reDriveBenefitDelivery = (
	context: PaymentContext,
	grant: BenefitGrantResponse,
	benefit: BenefitResponse,
): Promise<void> =>
	dispatchPluginLifecycleHook(context.plugins, "onBenefitGranted", {
		benefitGrantId: grant.id,
		benefitId: grant.benefit_id,
		customerId: grant.customer_id,
		benefitType: benefit.type,
		subscriptionId: grant.subscription_id,
	});

export const handleBenefitFulfillmentSweep = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	_queues: InternalQueues,
	adapter: DBAdapter,
	_apiVersion: ApiVersion,
) => {
	const nowMs = realClock.now().getTime();
	const staleBefore = new Date(nowMs - FULFILLMENT_STALE_MS);
	const giveUpBeforeMs = nowMs - MAX_FULFILLMENT_PENDING_MS;
	const fulfillmentContext = { ...context, internalAdapter, adapter };

	const batch = await internalAdapter.findStalePendingBenefitFulfillments(
		staleBefore,
		FULFILLMENT_SWEEP_BATCH_LIMIT,
	);

	let redriven = 0;
	let failed = 0;

	for (const fulfillment of batch) {
		try {
			const grant = await internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (!grant) continue;
			if (grant.status !== BenefitGrantStatus.GRANTED) {
				await recordFulfillmentTransition(fulfillmentContext, {
					customerId: grant.customer_id,
					fulfillmentId: fulfillment.id,
					from: STALE_PENDING_FULFILLMENT_STATUSES,
					patch: {
						status: BenefitFulfillmentStatus.FAILED,
						last_error: `benefit grant is ${grant.status}`,
						attempts: MAX_FULFILLMENT_ATTEMPTS,
					},
				});
				continue;
			}
			const benefit = await internalAdapter.findBenefitById(grant.benefit_id);
			if (!benefit) continue;

			const pendingTooLong = fulfillment.created_at * 1000 < giveUpBeforeMs;
			if (fulfillment.attempts >= MAX_FULFILLMENT_ATTEMPTS || pendingTooLong) {
				const terminal = await recordFulfillmentTransition(fulfillmentContext, {
					customerId: grant.customer_id,
					fulfillmentId: fulfillment.id,
					from: STALE_PENDING_FULFILLMENT_STATUSES,
					patch: {
						status: BenefitFulfillmentStatus.FAILED,
						last_error: pendingTooLong
							? "delivery never completed (pending too long)"
							: "exceeded max delivery attempts",
					},
					event: { kind: "failed" },
				});
				if (terminal) failed += 1;
				continue;
			}

			await reDriveBenefitDelivery(context, grant, benefit);
			redriven += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_fulfillment_sweep",
						fulfillmentId: fulfillment.id,
					},
				},
			);
		}
	}

	const failedBatch =
		await internalAdapter.findStaleRetriableFailedBenefitFulfillments(
			staleBefore,
			MAX_FULFILLMENT_ATTEMPTS,
			FULFILLMENT_SWEEP_BATCH_LIMIT,
		);

	let retried = 0;

	for (const fulfillment of failedBatch) {
		try {
			const grant = await internalAdapter.findBenefitGrantById(
				fulfillment.benefit_grant_id,
			);
			if (!grant) continue;
			if (grant.status !== BenefitGrantStatus.GRANTED) {
				await recordFulfillmentTransition(fulfillmentContext, {
					customerId: grant.customer_id,
					fulfillmentId: fulfillment.id,
					from: RETRIABLE_FAILED_FULFILLMENT_STATUSES,
					patch: {
						status: BenefitFulfillmentStatus.FAILED,
						last_error: `benefit grant is ${grant.status}`,
						attempts: MAX_FULFILLMENT_ATTEMPTS,
					},
				});
				continue;
			}
			const benefit = await internalAdapter.findBenefitById(grant.benefit_id);
			if (!benefit) continue;

			const reset = await recordFulfillmentTransition(fulfillmentContext, {
				customerId: grant.customer_id,
				fulfillmentId: fulfillment.id,
				from: RETRYABLE_FULFILLMENT_STATUSES,
				patch: { status: BenefitFulfillmentStatus.PENDING, last_error: null },
			});
			if (!reset) continue;

			await reDriveBenefitDelivery(context, grant, benefit);
			retried += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_fulfillment_sweep_retry_failed",
						fulfillmentId: fulfillment.id,
					},
				},
			);
		}
	}

	return {
		scanned: batch.length + failedBatch.length,
		redriven,
		failed,
		retried,
	};
};

const METER_CREDIT_EXPIRY_CURSOR_KEY = "sweep:meter_credit_expiry:cursor";

const meterCreditExpiryCursorSchema = z.object({
	expiry_due_at: z.coerce.date(),
	id: z.string().min(1),
});

const warnMeterCreditExpiryCursorFailure = (
	context: PaymentContext,
	action: string,
	message: string,
	error: unknown,
) => {
	context.logger.warn(message, {
		domain: "queue",
		action,
		outcome: "degraded",
		error:
			error instanceof Error
				? { name: error.name, message: error.message }
				: { message: String(error) },
		details: { operation: "meter_credit_expiry_sweep" },
	});
};

const readMeterCreditExpiryCursor = async (context: PaymentContext) => {
	try {
		return meterCreditExpiryCursorSchema.safeParse(
			await context.options.redis.get(METER_CREDIT_EXPIRY_CURSOR_KEY),
		).data;
	} catch (error) {
		warnMeterCreditExpiryCursorFailure(
			context,
			"meter_credit_expiry.cursor_read_failed",
			"Meter credit expiry sweep could not read its saved position; this run starts from the oldest due credit",
			error,
		);
		return undefined;
	}
};

const saveMeterCreditExpiryCursor = async (
	context: PaymentContext,
	after: { expiry_due_at: Date; id: string } | undefined,
) => {
	const { redis } = context.options;
	try {
		if (after) {
			await redis.set(METER_CREDIT_EXPIRY_CURSOR_KEY, {
				expiry_due_at: after.expiry_due_at.toISOString(),
				id: after.id,
			});
		} else {
			await redis.del(METER_CREDIT_EXPIRY_CURSOR_KEY);
		}
	} catch (error) {
		warnMeterCreditExpiryCursorFailure(
			context,
			"meter_credit_expiry.cursor_write_failed",
			"Meter credit expiry sweep could not save its position; the next run starts from the last saved position",
			error,
		);
	}
};

export const expireDueMeterCredits = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	limit: number,
) => {
	const before = now();
	const scanCap = limit * 10;
	const expiryContext = { ...context, internalAdapter, adapter };
	let after: { expiry_due_at: Date; id: string } | undefined =
		await readMeterCreditExpiryCursor(context);
	let due = 0;
	let expired = 0;
	let failed = 0;
	let reachedEnd = false;
	while (expired < limit && due < scanCap) {
		const size = Math.min(limit, scanCap - due);
		const page = await internalAdapter.findMeterCreditsDueForExpiry(
			before,
			size,
			after,
		);
		let scanned = 0;
		for (const row of page) {
			if (expired >= limit) break;
			due += 1;
			scanned += 1;
			after = { expiry_due_at: row.expiry_due_at, id: row.id };
			try {
				const taken = await expireMeterCreditWithState(
					expiryContext,
					row.credit_id,
				);
				if (taken > 0) expired += 1;
			} catch (error) {
				failed += 1;
				context.logger.error(
					error instanceof Error ? error : new Error(String(error)),
					{
						details: {
							operation: "meter_credit_expiry_sweep",
							creditId: row.credit_id,
						},
					},
				);
			}
		}
		if (page.length < size && scanned === page.length) {
			reachedEnd = true;
			break;
		}
	}
	if (reachedEnd) {
		await saveMeterCreditExpiryCursor(context, undefined);
	} else if (after) {
		await saveMeterCreditExpiryCursor(context, after);
	}
	return { due, expired, failed };
};
