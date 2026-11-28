import {
	ApiError,
	paymentErrorFor,
	type PaymentErrorSource,
	TestClocksDisabledError,
} from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { ProviderRequestStatus } from "@senly/machines";
import { benefitFulfillmentLifecycle } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import {
	paymentIntentLifecycle,
	transitionPaymentIntent,
} from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import {
	refundLifecycle,
	transitionRefund,
} from "@senly/machines/refund/refund.transition.machine";
import { transitionSubscription } from "@senly/machines/subscription/subscription.transition.machine";
import {
	AgentOrderStatus,
	AuditAction,
	AuditActor,
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CollectionMethod,
	EventsEnum,
	formatMoney,
	InvoiceStatus,
	money,
	PaymentIntentStatus,
	ProrationBehavior,
	ProviderCallbackOutcome,
	RefundStatus,
	SubscriptionStatus,
	TrialMissingPaymentMethod,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import * as z from "zod";

import {
	AGENT_ORDER_COMPLETE_SOURCES,
	getCompletedAgentOrderUpdate,
} from "@/core/agents/order-state-machine";
import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import {
	generateEventIdempotencyKey,
	subscriptionEndedEventIdempotencyKey,
} from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { expireMeterCreditWithState } from "@/core/benefits/credit-expiry";
import {
	MAX_FULFILLMENT_ATTEMPTS,
	recordFulfillmentTransition,
	RETRIABLE_FAILED_FULFILLMENT_STATUSES,
	STALE_PENDING_FULFILLMENT_STATUSES,
} from "@/core/benefits/fulfillment-events";
import {
	announceRevokedGrant,
	grantBenefitsForPurchase,
	revokeBenefitsForRefundedPayment,
	revokeBenefitsForScope,
} from "@/core/benefits/grant-service";
import { syncSubscriptionBenefits } from "@/core/benefits/plan-change";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { readTrackedDiscountRedemptionIds } from "@/core/checkout/alternate-currencies";
import { readCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { readCheckoutEntitledBenefits } from "@/core/checkout/entitled-benefits";
import { lateCheckoutCreditTotal } from "@/core/checkout/late-payment-credit";
import { findProductIdsForLineItems } from "@/core/checkout/line-item-products";
import {
	claimCheckoutDiscount,
	recordCheckoutDiscountRedemption,
} from "@/core/checkout/session-discount";
import {
	grantCheckoutSubscriptionBenefits,
	isCheckoutCollectingInvoice,
} from "@/core/checkout/subscription-checkout";
import {
	isBreakerRefusal,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import {
	PROVIDER_CALL_SETTINGS,
	type ProviderCallMethod,
} from "@/core/circuit-breaker/provider-call-policy";
import { queueAfterTransactionHook, runWithTransaction } from "@/core/context";
import { now, realClock, runWithClock } from "@/core/context/clock";
import {
	applyBalanceToInvoice,
	type CustomerBalanceEffectsInput,
	isBalanceFundingIntent,
	type InvoiceFinalizationBalance,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import { completePaymentMethodConfirmation } from "@/core/customer-portal/payment-method-confirmation";
import {
	attemptProviderMetadata,
	attemptProviderTransactionId,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import { stripPrefix } from "@/core/db/utils";
import {
	isUniqueConstraintViolation,
	violatesConstraint,
} from "@/core/idempotency";
import { enqueueInvoiceFinalizedEmail } from "@/core/invoices/finalized-email";
import { finalizedInvoiceNumber } from "@/core/invoices/invoice-number";
import type { InvoicePaymentOutcome } from "@/core/invoices/settle-invoice";
import {
	applySucceededPaymentToInvoice,
	refundPaymentForExpiredCheckoutSession,
	refundPaymentForSupersededCheckoutSession,
	resumeAutomaticRefund,
	resumeReceiptRefund,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import type {
	CanceledInvoicePaymentIntent,
	InvoicePaymentCancellationReason,
	UncollectibleInvoice,
	VoidedInvoice,
} from "@/core/invoices/void-invoice";
import {
	IN_FLIGHT_PAYMENT_INTENT_STATUSES,
	cancelUnsentPaymentIntentInTransaction,
	markInvoiceUncollectibleInTransaction,
	runCanceledInvoicePaymentIntentEffects,
	runVoidedInvoiceEffects,
	voidSubscriptionInvoicesInTransaction,
} from "@/core/invoices/void-invoice";
import {
	closeLiveAttempts,
	currentPromptRound,
	failStkAttempt,
	hasPromptSendClaim,
	isLivePaymentAttempt,
	isUnsentPaymentIntent,
	markStkAttemptOutcomeUnknown,
	noteLiveStkAttempt,
	type PreparedAttemptData,
	readAttemptRound,
	recordStkAttemptPrompt,
	releaseStkAttempt,
	settleStkAttempt,
	stkAttemptReference,
	stkSendPhase,
	type StkSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import {
	confirmAccount,
	prepareConfirmRoute,
} from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSend } from "@/core/payments/attempts/send-attempt";
import { isCallbackAmountAcceptable } from "@/core/payments/callback-amount";
import { postPaymentCapture } from "@/core/payments/capture";
import {
	dunningScanLeadDays,
	planDunningAction,
} from "@/core/payments/dunning-cadence";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { recordCallbackOutcome } from "@/core/payments/inbound/callback-log";
import { announceLinkedPaymentReceipt } from "@/core/payments/linked-payment-receipt";
import {
	defaultAmountStep,
	isOnAmountStep,
	providerAmountStep,
	quantizeToAmountStep,
	refuseUnchargeableAmount,
	stepUnitsToMinorUnits,
} from "@/core/payments/money-scale";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import type {
	PaymentRoute,
	PaymentSelection,
} from "@/core/payments/payment-method-router";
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
	type PaymentErrorRegistry,
	providerResultError,
	routeErrorSource,
} from "@/core/payments/provider-errors";
import {
	providerMetadataRecord,
	reversalAckFields,
	reversalResultFields,
	stkResultMetadata,
} from "@/core/payments/provider-metadata";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { PULL_RECOVERY_SWEEP_EVERY_MS } from "@/core/payments/pull-sweeper";
import { recordIntentReceiptAllocation } from "@/core/payments/receipt-allocations";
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
	wakeRefundsAwaitingReceipt,
} from "@/core/payments/refund-reversal-claim";
import { isSendStateUnreadable } from "@/core/payments/send-state";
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
	resolveReversalTransactionId,
	stkAccountReference,
	stkReceiptNumber,
} from "@/core/payments/stk-receipt";
import { verifyStkReceipt } from "@/core/payments/stk-receipt-verification";
import { flagStkReconciliation } from "@/core/payments/stk-reconciliation";
import { dispatchPluginLifecycleHook } from "@/core/plugins/runtime";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import {
	DARAJA_NETWORK_ID,
	DARAJA_PROVIDER_ID,
	type DarajaAdapter,
	formatDarajaTimestamp,
	isDarajaAdapter,
	isDarajaRefusal,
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
	outcomeUnknownMetadata,
} from "@/core/providers/daraja/initiation-outcome";
import { mapDarajaTransactionStatus } from "@/core/providers/daraja/process";
import { REVERSAL_REQUESTED_AT } from "@/core/providers/daraja/reversal-requests";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "@/core/providers/daraja/stk-result-codes";
import type {
	ReversalResponse,
	STKPushResponse,
	STKQueryResponse,
} from "@/core/providers/daraja/types";
import {
	isDarajaPullConfigured,
	isDarajaTransactionStatusConfigured,
	normalizePhoneNumber,
} from "@/core/providers/daraja/utils";
import {
	hashProviderPayload,
	serializeProviderPayload,
} from "@/core/providers/provider-events";
import { withDuplicateWorkGuard } from "@/core/redis";
import type {
	BenefitGrantResponse,
	BenefitResponse,
	CustomerResponse,
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	RefundResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import {
	computeRefundableAmount,
	REFUND_CONSUMING_STATUSES,
} from "@/core/schemas";
import {
	INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
	RENEWING_SUBSCRIPTION_STATUSES,
} from "@/core/subscriptions/billing-period";
import type {
	InvoicePaymentFailure,
	SubscriptionStatusChange,
} from "@/core/subscriptions/dunning";
import {
	dunningPolicyOf,
	findSentPromptTimes,
	invoicePaymentLink,
	recordInvoiceAutoChargeRefusal,
	recordInvoicePaymentFailure,
	recordUnstartedInvoiceChargeFailure,
	resolveInvoiceDunningState,
	restoreSubscriptionAfterPayment,
	runInvoicePaymentFailureEffects,
	runSubscriptionRestoredEffects,
	scheduleDunningFollowUps,
	settleCloseRetryReminder,
} from "@/core/subscriptions/dunning";
import {
	canApplySubscriptionEvent,
	DUNNING_EXHAUSTED_UNPAID_SOURCES,
	SUBSCRIPTION_EXPIRE_SOURCES,
	SUBSCRIPTION_MARK_UNPAID_SOURCES,
	SUBSCRIPTION_TRIAL_END_SOURCES,
} from "@/core/subscriptions/lifecycle";
import { trialCancelsAtEnd } from "@/core/subscriptions/reminders";
import {
	requeueHeldCollection,
	resumeSubscriptionInTransaction,
	startRestartedPeriod,
} from "@/core/subscriptions/resume";
import type { ResolvedDunningConfig } from "@/core/subscriptions/retry-policy";
import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	deferPastFullPromptDay,
	dunningEndAt,
	dunningEpisodeEnd,
	MAX_DUNNING_REMINDER_OFFSET_DAYS,
	maxDunningAttempts,
	planNextRetry,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import type {
	RecordedScheduleChange,
	RecordedScheduleTransition,
} from "@/core/subscriptions/schedule-events";
import {
	applyDueSubscriptionSchedule,
	cancelPendingSubscriptionSchedule,
} from "@/core/subscriptions/schedule-events";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	SweepPage,
	TestClockRef,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	InvoiceJobData,
	PaymentCallbackJobData,
	StkPromptChargeCheckJobData,
	StkReceiptVerificationJobData,
	PaymentInitiationJobData,
	PaymentStatusCheckJobData,
	ReceiptVerifyJobData,
	RefundInitiationJobData,
	RefundResultJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";
import { getCurrentUnixTimestamp } from "@/core/utils/time";
import type { ApiVersion } from "@/core/utils/version";
import { DEFAULT_VERSION } from "@/core/utils/version";

import { delayedError, unrecoverableError } from "../bullmq";
import {
	enqueueAttemptCheckJob,
	enqueueEmail,
	enqueueInvoiceAutoCharge,
	enqueueInvoiceDunningCharge,
	enqueueInvoiceFinalize,
	enqueuePaymentCallback,
	enqueueRefundCheckJob,
	enqueueRefundSendJob,
	enqueueSubscriptionIncompleteExpiry,
	requeueSubscriptionDunning,
	requeueSubscriptionResume,
	scheduleAttemptCheckJob,
	scheduleDunningReminder,
	scheduleSubscriptionRenewal,
	wakeRefundReceiptLookup,
} from "../queues/jobs";

const OPEN_INVOICE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.REQUIRES_ACTION,
	PaymentIntentStatus.PROCESSING,
];

const MARK_UNPAID = { type: "MARK_UNPAID" } as const;
const TRIAL_END = { type: "TRIAL_END" } as const;
const INITIATION_UNSENT_SOURCES = paymentIntentLifecycle.sources({
	type: "INITIATION_UNSENT",
});
const PAYMENT_SUCCEEDED_SOURCES = paymentIntentLifecycle.sources({
	type: "PAYMENT_SUCCEEDED",
});
export const DUNNING_EXHAUSTED_FAILABLE_STATUSES: PaymentIntentStatus[] = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
];
const ATTEMPT_FAILED_SOURCES = paymentIntentLifecycle.sources({
	type: "ATTEMPT_FAILED",
});

const STK_STATUS_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;

const STK_RECEIPT_RETRY_DELAY_MS = 15 * 60_000;
const STK_RECEIPT_LOOKUP_WINDOW_SECONDS = 48 * 60 * 60;

const FAILABLE_REFUND_STATUSES = refundLifecycle.sources({
	type: "REFUND_FAILED",
});
const RETRYABLE_FULFILLMENT_STATUSES = benefitFulfillmentLifecycle.sources({
	type: "RETRY",
});

const getPaymentStatusRetryDelay = (attempt: number) =>
	STK_STATUS_RETRY_DELAYS_MS[
		Math.min(Math.max(attempt - 1, 0), STK_STATUS_RETRY_DELAYS_MS.length - 1)
	];

const emitJobStateChanged = (
	internalAdapter: InternalAdapter,
	apiVersion: ApiVersion,
	job: Job<SubscriptionJobData>,
	customerId: string,
) =>
	emitCustomerStateChanged(
		{ internalAdapter, version: apiVersion, requestId: `job:${job.id}` },
		customerId,
	);

const lockSubscriptionAndEmitStateChanged = async (
	internalAdapter: InternalAdapter,
	apiVersion: ApiVersion,
	job: Job<SubscriptionJobData>,
	subscription: SubscriptionResponse,
) => {
	await internalAdapter.lockSubscription(subscription.id);
	await emitJobStateChanged(
		internalAdapter,
		apiVersion,
		job,
		subscription.customer_id,
	);
};

class LostSubscriptionUpdate extends Error {}

const unlessLostSubscriptionUpdate = (error: unknown) => {
	if (error instanceof LostSubscriptionUpdate) {
		return { result: null, event: null };
	}
	throw error;
};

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

export const storedProviderPayload = async (
	internalAdapter: Pick<InternalAdapter, "findProviderCallbackById">,
	providerCallbackId: string | undefined,
	summary: Record<string, unknown>,
) => {
	const stored = providerCallbackId
		? await internalAdapter.findProviderCallbackById(
				stripPrefix(providerCallbackId),
			)
		: null;
	return serializeProviderPayload(stored?.body ?? summary);
};

const amountStepFor = (
	registry: ProviderRegistry | undefined,
	currency: string | undefined,
): number =>
	currency
		? (registry?.router().amountRules(currency).step ??
			defaultAmountStep(currency))
		: 100;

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
		provider_recorded_at: completedAt,
		receiver_account_id:
			paymentRegistry?.router().byNetwork(DARAJA_NETWORK_ID, {
				testClock: Boolean(paymentIntent.test_clock_id),
			})?.network.accounts[0] ?? "",
		payer_phone_number: state.phone_number,
		normalized_payer_phone_number: state.phone_number,
		payer_is_masked: false,
		payment_intent_id: paymentIntent.id,
		raw_payload: {
			checkout_request_id: state.provider_transaction_id,
			provider_receipt_number: receiptNumber,
		},
		network: DARAJA_NETWORK_ID,
		asset_id: paymentIntent.currency,
		asset_amount: String(charged),
	});
};

const recoverWorkerPaymentIntentInitiationFailure = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	errorSource: PaymentErrorSource,
) => {
	await runWithTransaction(
		adapter,
		async () => {
			await internalAdapter.lockPaymentIntent(paymentIntentId);
			const live = await internalAdapter.findPaymentIntentById(paymentIntentId);
			if (!live || (await hasPromptSendClaim(internalAdapter, live.id))) return;
			const paymentError = paymentErrorFor(
				"payment_initiation_failed",
				realClock.now(),
				errorSource,
			);
			const requeued = await internalAdapter.updatePaymentIntentStatusIfCurrent(
				paymentIntentId,
				INITIATION_UNSENT_SOURCES,
				{
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				},
			);
			if (requeued) {
				await closeLiveAttempts(
					{ adapter, internalAdapter },
					paymentIntentId,
					"FAIL",
					{ last_error: paymentError },
				);
			}
		},
		{ requireTransaction: true },
	);
};

export const runWorkerPostCommitEffects = async (
	context: PaymentContext,
	event?: { id: string } | null,
	scope?: string,
	task?: () => Promise<unknown>,
) => {
	await runPostCommitEffects(
		{ context },
		{
			event,
			scope,
			task,
		},
	);
};
export const getWorkerApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type: string | null;
		object_id: string | null;
		api_version: string | null;
	} | null,
) =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

export const getWorkerAuditMetadata = (requestId?: string | null) =>
	requestId ? { metadata: { request_id: requestId } } : {};

export const runWorkerResourceTransitionEffects = async (options: {
	context: PaymentContext;
	internalAdapter: InternalAdapter;
	change: {
		result: Record<string, unknown>;
		event: {
			id: string;
			type: string;
			object_type: string | null;
			object_id: string | null;
			api_version: string | null;
			request_id?: string | null;
		} | null;
	};
	scope: string;
	runtimeType: string;
	domain: string;
	action: string;
	objectType: string;
	objectId: string;
	before?: Record<string, unknown>;
	auditAction?: AuditAction;
}) => {
	await runWorkerPostCommitEffects(
		options.context,
		options.change.event,
		options.scope,
		async () => {
			emitEvent(options.context, {
				type: options.runtimeType,
				data: buildEventData({
					domain: options.domain,
					action: options.action,
					resource: options.change.result,
					apiEvent: getWorkerApiEventMeta(options.change.event),
				}),
			});

			const auditApiVersion = options.change.event
				? (options.change.event.api_version ?? DEFAULT_VERSION)
				: DEFAULT_VERSION;

			await options.internalAdapter.createAuditLog({
				action: options.auditAction ?? AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: options.objectType,
				object_id: options.objectId,
				changes: options.before
					? {
							before: options.before,
							after: options.change.result,
						}
					: {
							after: options.change.result,
						},
				api_version: auditApiVersion,
				...getWorkerAuditMetadata(options.change.event?.request_id),
			});
		},
	);
};

const runScheduleTransitionEffects = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	options: {
		change: RecordedScheduleChange | RecordedScheduleTransition;
		customerId: string;
		subscriptionId: string;
		scope: string;
	},
) => {
	const { change } = options;
	await runWorkerPostCommitEffects(
		context,
		change.event,
		options.scope,
		async () => {
			emitEvent(context, {
				type: change.event.type,
				data: buildEventData({
					domain: "subscription_schedule",
					action: change.event.type.replace(/^subscription_schedule\./, ""),
					resource: change.schedule,
					apiEvent: getWorkerApiEventMeta(change.event),
					related: {
						subscription: { id: options.subscriptionId },
						customer: { id: options.customerId },
					},
				}),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "subscription_schedule",
				object_id: change.schedule.id,
				changes: { before: change.previous, after: change.schedule },
				api_version: change.event.api_version ?? DEFAULT_VERSION,
				...getWorkerAuditMetadata(change.event.request_id),
			});
		},
	);
	if ("outcome" in change && change.outcome !== "failed") {
		await syncSubscriptionBenefits(context, {
			customerId: options.customerId,
			subscriptionId: options.subscriptionId,
		}).catch((error: unknown) => {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_sync_after_scheduled_change_failed",
						subscriptionId: options.subscriptionId,
					},
				},
			);
		});
	}
};

const requireCustomer = async (
	internalAdapter: InternalAdapter,
	customerId: string,
) => {
	const customer = await internalAdapter.findCustomerById(customerId);
	if (!customer) {
		throw new Error(`Customer ${customerId} not found`);
	}

	return customer;
};

const resolveAutoChargeMethod = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	customer: CustomerResponse,
) => {
	const ownMethodId = invoice.subscription_id
		? ((await internalAdapter.findSubscriptionById(invoice.subscription_id))
				?.payment_method_id ?? null)
		: invoice.payment_method_id;
	if (ownMethodId) {
		const own = await internalAdapter.findPaymentMethodPayer(ownMethodId);
		if (own && own.customer_id === customer.id) {
			return own;
		}
	}
	if (customer.default_payment_method) {
		const fallback = await internalAdapter.findPaymentMethodPayer(
			customer.default_payment_method,
		);
		if (fallback && fallback.customer_id === customer.id) {
			return fallback;
		}
	}
	return null;
};

const resolveAutoChargeRoute = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	customer: CustomerResponse,
): Promise<
	{ kind: "no_payment_method" } | { kind: "routed"; route: PaymentRoute }
> => {
	const method = await resolveAutoChargeMethod(
		internalAdapter,
		invoice,
		customer,
	);
	if (!method || !method.payer || !method.payer.value) {
		return { kind: "no_payment_method" };
	}
	if (!context.paymentRegistry.has(method.provider, invoice.test_clock_id)) {
		const refusal = context.paymentRegistry.refusal(
			method.provider,
			"operator",
		);
		throw Object.assign(unrecoverableError(refusal.message), {
			cause: refusal,
			errorCode: refusal.errorCode,
		});
	}
	const providerAdapter = context.paymentRegistry.adapter(
		method.provider,
		invoice.test_clock_id,
	);
	const match = providerAdapter
		.describe()
		.networks.filter(
			(candidate) =>
				candidate.flow === "PUSH_PROMPT" &&
				candidate.payer.type === method.payer?.type,
		)
		.flatMap((candidate) => {
			const asset = candidate.assets.find(
				(item) => item.unit === invoice.currency,
			);
			return asset ? [{ network: candidate, asset }] : [];
		})[0];
	if (!match) {
		return { kind: "no_payment_method" };
	}
	const selection: PaymentSelection = {
		type: match.network.methodType,
		network: match.network.id,
		asset: match.asset.id,
		payer: method.payer.value,
		channel: "checkout",
	};
	const route = context.paymentRegistry.router().route(selection, {
		currency: invoice.currency,
		testClock: Boolean(invoice.test_clock_id),
	});
	refuseUnchargeableAmount(invoice.amount_due, route.asset);
	return { kind: "routed", route };
};

const prepareAutoChargeAttempt = (
	route: PaymentRoute,
	intent: Pick<PaymentIntentResponse, "id" | "amount" | "currency">,
): PreparedAttemptData => {
	const prepared = prepareConfirmRoute(route, intent);
	return {
		provider: route.provider,
		network: route.network.id,
		flow: route.flow,
		asset_id: route.asset.id,
		asset_symbol: route.asset.symbol,
		asset_decimals: route.asset.decimals,
		asset_unit: route.asset.unit,
		asset_amount: prepared?.amount ?? BigInt(intent.amount),
		account: confirmAccount(route, prepared),
		payer_type:
			route.payer !== null &&
			(route.network.payer.type === "phone" ||
				route.network.payer.type === "address")
				? route.network.payer.type
				: null,
		payer_identifier: route.payer,
		next_action: prepared?.nextAction ?? null,
	};
};

const isCollectionSuspended = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string | null,
) => {
	if (!subscriptionId) return false;
	const subscription =
		await internalAdapter.findSubscriptionById(subscriptionId);
	return subscription?.status === SubscriptionStatus.PAUSED;
};

const isAutoChargeWithheld = async (
	internalAdapter: InternalAdapter,
	subscriptionId: string | null,
) => {
	if (!subscriptionId) return false;
	const subscription =
		await internalAdapter.findSubscriptionById(subscriptionId);
	return (
		subscription?.status === SubscriptionStatus.PAUSED ||
		subscription?.status === SubscriptionStatus.UNPAID
	);
};

export const runOnRowClock = async <T>(
	internalAdapter: InternalAdapter,
	testClockId: string | null,
	fn: () => Promise<T>,
): Promise<T> =>
	runWithClock(await resolveRowClock(internalAdapter, testClockId), fn);

export type DarajaAdapterResolver = (
	testClockId: string | null,
) => DarajaAdapter | Promise<DarajaAdapter>;

export const resolveRowDarajaAdapter = async (
	darajaAdapterFor: DarajaAdapterResolver,
	testClockId: string | null,
): Promise<DarajaAdapter> => {
	try {
		return await darajaAdapterFor(testClockId);
	} catch (error) {
		if (!(error instanceof TestClocksDisabledError)) throw error;
		throw Object.assign(unrecoverableError(error.message), {
			errorCode: error.errorCode,
		});
	}
};

export const callDarajaThroughBreaker = <T>(
	breakers: ProviderCircuitBreakers,
	testClockId: string | null,
	method: ProviderCallMethod,
	call: (signal: AbortSignal) => Promise<T>,
): Promise<T> =>
	testClockId || !breakers.providers.has(DARAJA_PROVIDER_ID)
		? call(AbortSignal.timeout(PROVIDER_CALL_SETTINGS.timeoutMs[method]))
		: breakers.providers
				.calls(DARAJA_PROVIDER_ID)
				.callThroughBreaker(DARAJA_NETWORK_ID, method, call, isDarajaRefusal);

export const holdOnUnreadableSendState = async (
	run: () => Promise<unknown>,
	hold: () => Promise<unknown>,
) => {
	try {
		return await run();
	} catch (error) {
		if (!isSendStateUnreadable(error)) throw error;
		await hold();
	}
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

		const checkoutSession =
			await internalAdapter.findCheckoutSessionByPaymentIntentId(
				data.payment_intent_id,
			);

		if (checkoutSession) {
			let completedCheckoutSession =
				checkoutSession.status === CheckoutSessionStatus.COMPLETE
					? checkoutSession
					: null;
			if (checkoutSession.status !== CheckoutSessionStatus.COMPLETE) {
				const completedAt = getCurrentUnixTimestamp();
				let discountRefusedEvent: EventResponse | null = null;

				const checkoutSessionCompleted = await atomicStateChange(
					adapter,
					internalAdapter,
					{
						execute: async () => {
							const internalMetadata =
								await internalAdapter.findCheckoutSessionInternalMetadata(
									stripPrefix(checkoutSession.id),
								);
							const chargeSnapshot = readCheckoutChargeSnapshot(
								internalMetadata,
								data.payment_intent_id,
							);
							const ownedRedemptionIds =
								readTrackedDiscountRedemptionIds(internalMetadata);
							const chargedDiscounts =
								checkoutSession.mode === CheckoutSessionMode.PAYMENT
									? (chargeSnapshot?.discounts ?? [])
									: [];
							if (chargedDiscounts.length > 0) {
								await internalAdapter.lockCustomer(
									stripPrefix(checkoutSession.customer_id),
								);
								let claimed = true;
								for (const entry of [...chargedDiscounts].sort((a, b) =>
									stripPrefix(a.discount_id).localeCompare(
										stripPrefix(b.discount_id),
									),
								)) {
									claimed = await claimCheckoutDiscount(adapter, {
										discount_id: entry.discount_id,
										customer_id: checkoutSession.customer_id,
										discount_code_id: entry.discount_code_id,
										owned_redemption_ids: ownedRedemptionIds,
									});
									if (!claimed) break;
								}
								if (!claimed) {
									const expired = await internalAdapter.expireCheckoutSession(
										stripPrefix(checkoutSession.id),
									);
									if (expired) {
										discountRefusedEvent = await internalAdapter.createEvent({
											type: EventsEnum.CHECKOUT_SESSION_EXPIRED,
											data: { checkout_session: expired },
											object_type: "checkout_session",
											object_id: stripPrefix(expired.id),
											api_version: apiVersion,
											request_id: `cb:${data.provider_transaction_id}`,
											idempotency_key: generateEventIdempotencyKey(
												EventsEnum.CHECKOUT_SESSION_EXPIRED,
												stripPrefix(expired.id),
											),
										});
									}
									return null;
								}
							}

							const completed =
								await internalAdapter.completeOpenCheckoutSession(
									stripPrefix(checkoutSession.id),
									completedAt,
									undefined,
									checkoutSession.currency,
								);
							if (completed) {
								for (const entry of chargedDiscounts) {
									await recordCheckoutDiscountRedemption(adapter, {
										checkout_session_id: completed.id,
										discount_id: entry.discount_id,
										customer_id: completed.customer_id,
										subscription_id: null,
										discount_amount: entry.amount,
										discount_code_id: entry.discount_code_id,
									});
								}
								if (completed.mode === CheckoutSessionMode.PAYMENT) {
									const entitled =
										await internalAdapter.findBenefitsForProducts(
											await findProductIdsForLineItems(
												internalAdapter,
												completed.line_items,
											),
										);
									await internalAdapter.recordCheckoutEntitledBenefits(
										stripPrefix(completed.id),
										entitled.map((benefit) => benefit.id),
									);
								}
							}
							return completed;
						},
						event: (session) =>
							session
								? {
										type: EventsEnum.CHECKOUT_SESSION_COMPLETED,
										data: { checkout_session: session },
										object_type: "checkout_session",
										object_id: stripPrefix(checkoutSession.id),
										api_version: apiVersion,
										request_id: `cb:${data.provider_transaction_id}`,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.CHECKOUT_SESSION_COMPLETED,
											stripPrefix(checkoutSession.id),
										),
									}
								: null,
						afterEvent: async () => {
							const agentOrder =
								await internalAdapter.findAgentOrderByCheckoutSessionId(
									stripPrefix(checkoutSession.id),
								);

							if (
								agentOrder &&
								agentOrder.status !== AgentOrderStatus.COMPLETED
							) {
								const completedOrderChange = await atomicStateChange(
									adapter,
									internalAdapter,
									{
										execute: () =>
											internalAdapter.updateAgentOrderIfStatus(
												stripPrefix(agentOrder.id),
												AGENT_ORDER_COMPLETE_SOURCES,
												getCompletedAgentOrderUpdate(agentOrder),
											),
										event: (order) =>
											order
												? {
														type: EventsEnum.AGENT_ORDER_UPDATED,
														data: {
															agent_order: order,
															previous_attributes: {
																status: agentOrder.status,
															},
														},
														object_type: "agent_order",
														object_id: stripPrefix(agentOrder.id),
														api_version: apiVersion,
														request_id: `cb:${data.provider_transaction_id}`,
														idempotency_key: generateEventIdempotencyKey(
															EventsEnum.AGENT_ORDER_UPDATED,
															`${stripPrefix(agentOrder.id)}:completed`,
														),
													}
												: null,
									},
								);

								const completedOrder = completedOrderChange.result;
								if (!completedOrder) return;

								await internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.SYSTEM,
									object_type: "agent_order",
									object_id: agentOrder.id,
									changes: {
										before: agentOrder,
										after: completedOrder,
									},
									api_version: apiVersion,
									metadata: {
										request_id: `cb:${data.provider_transaction_id}`,
									},
								});

								await queueAfterTransactionHook(() =>
									runPostCommitEffects(
										{ context },
										{
											event: completedOrderChange.event,
											scope: "agent.order.complete",
											task: async () => {
												emitEvent(context, {
													type: "agent_order.updated",
													data: buildEventData({
														domain: "agent_order",
														action: "updated",
														resource: completedOrder,
														apiEvent: completedOrderChange.event
															? {
																	id: completedOrderChange.event.id,
																	type: completedOrderChange.event.type,
																	objectType:
																		completedOrderChange.event.object_type ??
																		null,
																	objectId:
																		completedOrderChange.event.object_id ??
																		null,
																	apiVersion:
																		completedOrderChange.event.api_version ??
																		null,
																}
															: null,
													}),
												});
											},
										},
									),
								);
							}
						},
					},
				);

				const completedSession = checkoutSessionCompleted.result;
				if (discountRefusedEvent) {
					await runWorkerPostCommitEffects(
						context,
						discountRefusedEvent,
						"checkout_session.expired",
					);
				}

				if (!completedSession) {
					const currentSession = await internalAdapter.findCheckoutSessionById(
						stripPrefix(checkoutSession.id),
					);
					completedCheckoutSession =
						currentSession?.status === CheckoutSessionStatus.COMPLETE
							? currentSession
							: null;
					context.logger.warn(
						"Payment succeeded for a checkout session that is no longer OPEN; skipping session completion side effects",
						{
							checkout_session_id: checkoutSession.id,
							payment_intent_id: data.payment_intent_id,
							provider_transaction_id: data.provider_transaction_id,
						},
					);
					if (
						currentSession?.status === CheckoutSessionStatus.EXPIRED &&
						currentSession.mode !== CheckoutSessionMode.SUBSCRIPTION
					) {
						await refundPaymentForExpiredCheckoutSession(
							context,
							internalAdapter,
							adapter,
							currentSession,
							{
								apiVersion,
								requestId: `cb:${data.provider_transaction_id}`,
								providerAccountId: data.provider_account_id,
								provider: data.provider,
							},
						);
					}
				} else {
					completedCheckoutSession = completedSession;
					await runWorkerPostCommitEffects(
						context,
						checkoutSessionCompleted.event,
						"checkout_session.completed",
						async () => {
							emitEvent(context, {
								type: "checkout_session.completed",
								data: buildEventData({
									domain: "checkout_session",
									action: "completed",
									resource: completedSession,
									apiEvent: getWorkerApiEventMeta(
										checkoutSessionCompleted.event,
									),
								}),
							});

							await internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.SYSTEM,
								object_type: "checkout_session",
								object_id: checkoutSession.id,
								changes: {
									before: checkoutSession,
									after: completedSession,
								},
								api_version: apiVersion,
								metadata: {
									request_id: `cb:${data.provider_transaction_id}`,
								},
							});
						},
					);
					if (completedSession.mode === CheckoutSessionMode.SUBSCRIPTION) {
						await grantCheckoutSubscriptionBenefits(
							context,
							completedSession.subscription_id,
						);
					}
				}
			} else {
				const agentOrder =
					await internalAdapter.findAgentOrderByCheckoutSessionId(
						stripPrefix(checkoutSession.id),
					);

				if (agentOrder && agentOrder.status !== AgentOrderStatus.COMPLETED) {
					const completedOrderChange = await atomicStateChange(
						adapter,
						internalAdapter,
						{
							execute: () =>
								internalAdapter.updateAgentOrderIfStatus(
									stripPrefix(agentOrder.id),
									AGENT_ORDER_COMPLETE_SOURCES,
									getCompletedAgentOrderUpdate(agentOrder),
								),
							event: (order) =>
								order
									? {
											type: EventsEnum.AGENT_ORDER_UPDATED,
											data: {
												agent_order: order,
												previous_attributes: {
													status: agentOrder.status,
												},
											},
											object_type: "agent_order",
											object_id: stripPrefix(agentOrder.id),
											api_version: apiVersion,
											request_id: `cb:${data.provider_transaction_id}`,
											idempotency_key: generateEventIdempotencyKey(
												EventsEnum.AGENT_ORDER_UPDATED,
												`${stripPrefix(agentOrder.id)}:completed`,
											),
										}
									: null,
							afterEvent: async ({ result, event }) => {
								if (!result) return;
								await internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.SYSTEM,
									object_type: "agent_order",
									object_id: agentOrder.id,
									changes: {
										before: agentOrder,
										after: result,
									},
									api_version: event.api_version,
									metadata: {
										request_id: `cb:${data.provider_transaction_id}`,
									},
								});
							},
						},
					);

					const completedOrder = completedOrderChange.result;

					if (completedOrder) {
						await runPostCommitEffects(
							{ context },
							{
								event: completedOrderChange.event,
								scope: "agent.order.complete.repair",
								task: async () => {
									emitEvent(context, {
										type: "agent_order.updated",
										data: buildEventData({
											domain: "agent_order",
											action: "updated",
											resource: completedOrder,
											apiEvent: completedOrderChange.event
												? {
														id: completedOrderChange.event.id,
														type: completedOrderChange.event.type,
														objectType:
															completedOrderChange.event.object_type ?? null,
														objectId:
															completedOrderChange.event.object_id ?? null,
														apiVersion:
															completedOrderChange.event.api_version ?? null,
													}
												: null,
										}),
									});
								},
							},
						);
					}
				}
			}

			if (completedCheckoutSession?.mode === CheckoutSessionMode.PAYMENT) {
				const entitledBenefitIds = readCheckoutEntitledBenefits(
					await internalAdapter.findCheckoutSessionInternalMetadata(
						stripPrefix(completedCheckoutSession.id),
					),
				);
				if (entitledBenefitIds.length > 0) {
					await grantBenefitsForPurchase(context, {
						customerId: completedCheckoutSession.customer_id,
						benefitIds: entitledBenefitIds,
						paymentIntentId: data.payment_intent_id,
					});
				}
			}
		} else {
			await refundPaymentForSupersededCheckoutSession(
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
		}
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

const emitRefundLifecycle = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	change: {
		result: Record<string, unknown>;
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
		before?: Record<string, unknown>;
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
	extraMetadata?: Record<string, unknown>,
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
				FAILABLE_REFUND_STATUSES,
				{
					status: RefundStatus.FAILED,
					send_status:
						event.type === "REJECT"
							? ProviderRequestStatus.ANSWERED
							: ProviderRequestStatus.EXHAUSTED,
					failed_at: now(),
					last_error: lastError,
					provider_metadata: {
						...(current.provider_metadata as Record<string, unknown>),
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
		const receiptDeadline =
			(paymentIntent.completed_at ?? paymentIntent.created_at) +
			STK_RECEIPT_LOOKUP_WINDOW_SECONDS;
		if (getCurrentUnixTimestamp() >= receiptDeadline) {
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
		let lookupAttempt = 0;
		const waiting = await changeReversalUnderLock(
			adapter,
			internalAdapter,
			refund.id,
			{ type: "WAIT_FOR_RECEIPT" },
			(current) => {
				const currentMetadata = current.provider_metadata as Record<
					string,
					unknown
				> | null;
				lookupAttempt =
					(typeof currentMetadata?.receipt_lookup_attempts === "number"
						? currentMetadata.receipt_lookup_attempts
						: 0) + 1;
				return {
					provider_metadata: {
						...currentMetadata,
						awaiting_receipt: true,
						receipt_lookup_attempts: lookupAttempt,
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
		change: {
			provider_reference?: string;
			last_error?: PaymentError;
			provider_metadata: Record<string, unknown>;
		},
	) =>
		changeReversalUnderLock(
			adapter,
			internalAdapter,
			data.refund_id,
			event,
			(current) => ({
				...change,
				provider_metadata: {
					...(current.provider_metadata as Record<string, unknown>),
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

	await mergeClaimed(
		{ type: "ACK" },
		{
			...(ack.OriginatorConversationID
				? { provider_reference: ack.OriginatorConversationID }
				: {}),
			provider_metadata: {
				awaiting_receipt: undefined,
				originator_conversation_id: ack.OriginatorConversationID ?? null,
				conversation_id: ack.ConversationID ?? null,
				reversal_ack: reversalAckFields(ack),
				reversal_amount: stepUnitsToMinorUnits(reversalShillings, reversalStep),
			},
		},
	);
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
				...(current.provider_metadata as Record<string, unknown>),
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
				...(refund.provider_metadata as Record<string, unknown>),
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
		const metadata = current.provider_metadata as Record<string, unknown>;
		const failed = await internalAdapter.updateRefundStatusIfCurrent(
			current.id,
			FAILABLE_REFUND_STATUSES,
			{
				status: RefundStatus.FAILED,
				failed_at: now(),
				last_error: lastError,
				provider_metadata: {
					...metadata,
					reconciliation: {
						...(metadata.reconciliation as Record<string, unknown>),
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
	const statusConfirmsFailure =
		typeof data.result_code === "string" &&
		mapDarajaTransactionStatus(data.result_code) === TransactionStatus.FAILED;

	let reclaimedBalanceEvent: EventResponse | null = null;
	let externalReversalEvents: EventResponse[] = [];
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
									...(row.provider_metadata as Record<string, unknown>),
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
											...(current.provider_metadata as Record<string, unknown>),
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

					const reversalResultMetadata = {
						...(current.provider_metadata as Record<string, unknown>),
						...reversalResultFields(data),
						...(statusConfirmsFailure
							? { [REVERSAL_FAILURE_CONFIRMED_AT]: realClock.now().getTime() }
							: {}),
						...(data.retired_originator_conversation_id
							? {
									settled_by_originator_conversation_id:
										data.retired_originator_conversation_id,
								}
							: {}),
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
								...(current.provider_metadata as Record<string, unknown>),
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

					transitionRefund(current.status as RefundStatus, {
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
							[current.status as RefundStatus],
							{
								status: success ? RefundStatus.SUCCEEDED : RefundStatus.FAILED,
								...(success
									? {
											succeeded_at: now(),
											failed_at: null,
											last_error: null,
											...(data.provider_transaction_id
												? { provider_reference: data.provider_transaction_id }
												: {}),
										}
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

export const handleInvoiceFinalize = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "finalize" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) {
		throw new Error(`Invoice ${data.invoice_id} not found`);
	}
	return runOnRowClock(internalAdapter, invoice.test_clock_id, () =>
		finalizeDraftInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			invoice,
		),
	);
};

const finalizeDraftInvoice = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	invoice: InvoiceResponse,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "finalize" }>;

	if (invoice.status !== "DRAFT") {
		if (
			invoice.status === InvoiceStatus.OPEN &&
			invoice.auto_advance &&
			invoice.collection_method === "CHARGE_AUTOMATICALLY" &&
			!invoice.payment_intent_id
		) {
			await enqueueInvoiceAutoCharge(queues, { invoice_id: data.invoice_id });
		}
		return;
	}
	if (invoice.subscription_id && !invoice.auto_advance) return;
	if (await isCollectionSuspended(internalAdapter, invoice.subscription_id)) {
		return;
	}

	let balanceEvents: InvoiceFinalizationBalance["events"] = [];
	let restored: SubscriptionStatusChange | null = null;
	const invoiceFinalized = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const balance: InvoiceFinalizationBalance = {
				apiVersion,
				requestId: `job:${job.id}`,
				events: [],
			};
			const finalized = await internalAdapter.finalizeInvoice(
				data.invoice_id,
				undefined,
				{ requireAutoAdvance: invoice.subscription_id !== null, balance },
			);
			balanceEvents = balance.events;
			restored =
				finalized && balance.events.length > 0
					? await restoreSubscriptionAfterPayment(internalAdapter, finalized, {
							apiVersion,
							requestId: `job:${job.id}`,
						})
					: null;
			return finalized;
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_FINALIZED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_FINALIZED,
							data.invoice_id,
						),
					}
				: null,
		afterEvent: async ({ result: inv }) =>
			inv?.status === InvoiceStatus.PAID
				? internalAdapter.createEvent({
						type: EventsEnum.INVOICE_PAID,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_PAID,
							data.invoice_id,
						),
					})
				: null,
	});

	const result = invoiceFinalized.result;
	if (!result) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result, event: invoiceFinalized.event },
		scope: "invoice.finalized",
		runtimeType: "invoice.finalized",
		domain: "invoice",
		action: "finalized",
		objectType: "invoice",
		objectId: data.invoice_id,
		before: invoice,
	});

	if (invoiceFinalized.afterEvent) {
		await runWorkerPostCommitEffects(
			context,
			invoiceFinalized.afterEvent,
			"invoice.paid",
		);
	}
	await runCustomerBalanceEffects(context, { events: balanceEvents });
	await runSubscriptionRestoredEffects(context, restored);

	if (
		result.auto_advance &&
		result.collection_method === "CHARGE_AUTOMATICALLY"
	) {
		await enqueueInvoiceAutoCharge(queues, {
			invoice_id: data.invoice_id,
		});
	}

	await enqueueInvoiceFinalizedEmail(context, internalAdapter, queues, result);
};

export const handleInvoiceAutoCharge = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	token?: string,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) {
		throw new Error(`Invoice ${data.invoice_id} not found`);
	}
	return runOnRowClock(internalAdapter, invoice.test_clock_id, () =>
		autoChargeInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			invoice,
			token,
		),
	);
};

const autoChargeInvoice = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	invoice: InvoiceResponse,
	token: string | undefined,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;

	if (invoice.status !== "OPEN" || !invoice.auto_advance) return;
	if (invoice.amount_due <= 0) return;
	if (await isAutoChargeWithheld(internalAdapter, invoice.subscription_id)) {
		return;
	}
	if (
		await isCheckoutCollectingInvoice(internalAdapter, invoice.subscription_id)
	) {
		return;
	}
	const refusedForAmount = async (cause: unknown): Promise<boolean> => {
		if (
			!(cause instanceof ApiError) ||
			(cause.errorCode !== "PAYMENT_AMOUNT_EXCEEDS_LIMIT" &&
				cause.errorCode !== "INVALID_AMOUNT")
		) {
			return false;
		}
		const code =
			cause.errorCode === "INVALID_AMOUNT" ? "invalid_amount" : cause.errorCode;
		context.logger.warn(
			"Auto-charge refused: the payment method cannot charge this amount",
			{
				code,
				invoice_id: invoice.id,
				amount_due: invoice.amount_due,
			},
		);
		const refusal = await runWithTransaction(
			adapter,
			() =>
				recordInvoiceAutoChargeRefusal(internalAdapter, invoice.id, {
					apiVersion: context.version,
					requestId: `job:${job.id}`,
					error: { code, message: cause.message },
					dunning: dunningPolicyOf(context),
				}),
			{ requireTransaction: true },
		);
		await runInvoicePaymentFailureEffects(context, refusal);
		return true;
	};

	const invoiceAmountStep = amountStepFor(
		context.paymentRegistry,
		invoice.currency,
	);
	if (!isOnAmountStep(invoice.amount_due, invoiceAmountStep)) {
		context.logger.warn(
			"Auto-charge refused: invoice amount is not on the currency step",
			{
				code: "invalid_amount",
				invoice_id: invoice.id,
				amount_due: invoice.amount_due,
			},
		);
		const refusal = await runWithTransaction(
			adapter,
			() =>
				recordInvoiceAutoChargeRefusal(internalAdapter, invoice.id, {
					apiVersion: context.version,
					requestId: `job:${job.id}`,
					error: {
						code: "invalid_amount",
						message: `Amount ${invoice.amount_due} is ${formatMoney(money(invoice.amount_due, invoice.currency))}, but payments in ${invoice.currency} take a multiple of ${invoiceAmountStep} minor units`,
					},
					dunning: dunningPolicyOf(context),
				}),
			{ requireTransaction: true },
		);
		await runInvoicePaymentFailureEffects(context, refusal);
		return;
	}

	const paymentIntentId = data.payment_intent_id ?? invoice.payment_intent_id;
	let paymentIntent = paymentIntentId
		? await internalAdapter.findPaymentIntentById(paymentIntentId)
		: null;

	if (paymentIntentId && !paymentIntent) {
		throw new Error(`Payment intent ${paymentIntentId} not found`);
	}

	if (paymentIntent?.status === PaymentIntentStatus.SUCCEEDED) {
		const succeededPaymentIntent = paymentIntent;
		const invoicePayment = await runWithTransaction(
			adapter,
			() =>
				applySucceededPaymentToInvoice(
					internalAdapter,
					succeededPaymentIntent,
					{
						apiVersion: context.version,
						requestId: `job:${job.id}`,
						refundUnapplied: false,
						paymentRegistry: context.paymentRegistry,
					},
				),
			{ requireTransaction: true },
		);
		if (invoicePayment) {
			await runInvoicePaymentEffects(
				context,
				invoicePayment,
				DARAJA_PROVIDER_ACCOUNT_ID,
			);
			return;
		}
	}

	if (
		data.dunning_attempt !== undefined &&
		invoice.subscription_id &&
		(!paymentIntent ||
			!IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(paymentIntent.status))
	) {
		const at = now();
		const state = await resolveInvoiceDunningState(
			internalAdapter,
			invoice.id,
			dunningPolicyOf(context),
		);
		const promptWindow = {
			zone: state.zone,
			invoiceId: stripPrefix(invoice.id),
			config: state.config,
		};
		const windowAt = invoice.test_clock_id
			? at
			: deferPastFullPromptDay(snapToWindow(at, promptWindow), {
					...promptWindow,
					sentPrompts: await findSentPromptTimes(
						internalAdapter,
						stripPrefix(invoice.id),
					),
				});
		const episodeEnd = state.startedAt
			? dunningEpisodeEnd(state.startedAt, state.config)
			: null;
		if (episodeEnd !== null && windowAt.getTime() >= episodeEnd.getTime()) {
			const spent = await internalAdapter.updateInvoicePaymentAttempt(
				stripPrefix(invoice.id),
				{
					attempt_count: Math.max(
						invoice.attempt_count,
						maxDunningAttempts(state.config),
					),
					next_payment_attempt: Math.floor(
						dunningEndAt(episodeEnd, at).getTime() / 1000,
					),
				},
			);
			await scheduleDunningFollowUps(
				context,
				queues,
				invoice.subscription_id,
				spent,
			);
			return;
		}
		if (windowAt.getTime() > at.getTime()) {
			await job.moveToDelayed(windowAt.getTime(), token);
			throw delayedError();
		}
	}
	if (
		paymentIntent &&
		IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(paymentIntent.status)
	) {
		return;
	}

	const customer = await requireCustomer(internalAdapter, invoice.customer_id);
	const routed = await resolveAutoChargeRoute(
		context,
		internalAdapter,
		invoice,
		customer,
	).catch(async (cause: unknown) => {
		if (await refusedForAmount(cause)) return null;
		throw cause;
	});
	if (routed === null) return;
	if (routed.kind === "no_payment_method") {
		context.logger.warn("Auto-charge refused: no payment method to charge", {
			code: "NO_PAYMENT_METHOD",
			invoice_id: invoice.id,
			customer_id: invoice.customer_id,
		});
		const refusal = await runWithTransaction(
			adapter,
			() =>
				recordInvoiceAutoChargeRefusal(internalAdapter, invoice.id, {
					apiVersion: context.version,
					requestId: `job:${job.id}`,
					error: {
						code: "NO_PAYMENT_METHOD",
						message: `Customer ${invoice.customer_id} has no payment method to charge for invoice ${invoice.id}`,
					},
					dunning: dunningPolicyOf(context),
				}),
			{ requireTransaction: true },
		);
		await runInvoicePaymentFailureEffects(context, refusal);
		return;
	}
	const paymentRoute = routed.route;
	const catalogProvider = PROVIDER_CATALOG.some(
		(entry) => entry.adapterId === paymentRoute.provider,
	)
		? paymentRoute.provider
		: undefined;

	const shouldCreatePaymentIntent =
		!paymentIntent ||
		[
			PaymentIntentStatus.SUCCEEDED,
			PaymentIntentStatus.FAILED,
			PaymentIntentStatus.CANCELED,
		].includes(paymentIntent.status as PaymentIntentStatus);

	if (shouldCreatePaymentIntent) {
		const requestId = `job:${job.id}`;
		const linked = await atomicStateChange(adapter, internalAdapter, {
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockInvoiceWithOwners(invoice.id);
				const current = await internalAdapter.findInvoiceById(invoice.id);
				if (current?.status !== InvoiceStatus.OPEN || current.amount_due <= 0) {
					return null;
				}
				const open = (
					await internalAdapter.findPaymentIntentsByInvoice(invoice.id)
				).filter((intent) =>
					OPEN_INVOICE_PAYMENT_INTENT_STATUSES.includes(
						intent.status as PaymentIntentStatus,
					),
				);
				const superseded: CanceledInvoicePaymentIntent[] = [];
				let adopted: (typeof open)[number] | undefined;
				for (const intent of open) {
					if (!(await isUnsentPaymentIntent(internalAdapter, intent))) {
						adopted = intent;
						break;
					}
				}
				if (!adopted) {
					for (const intent of open) {
						if (!adopted && intent.amount === current.amount_due) {
							adopted = intent;
							continue;
						}
						const canceled = await cancelUnsentPaymentIntentInTransaction(
							{ adapter, internalAdapter },
							intent,
							{
								apiVersion: context.version,
								requestId,
								audit: {
									actor_type: AuditActor.SYSTEM,
									...getWorkerAuditMetadata(requestId),
								},
							},
							"payment_superseded",
						);
						if (!canceled) {
							throw new Error(
								`Payment intent ${intent.id} changed while invoice ${invoice.id} was auto-charged`,
							);
						}
						superseded.push(canceled);
					}
				}
				const target =
					adopted ??
					(await internalAdapter.createPaymentIntent({
						amount: current.amount_due,
						currency: current.currency,
						phone_number: paymentRoute.payer ?? undefined,
						customer_id: invoice.customer_id,
						provider: catalogProvider,
						invoice_id: data.invoice_id,
						subscription_id: invoice.subscription_id ?? undefined,
						description: `Payment for invoice ${invoice.number}`,
					}));
				const linkedInvoice = await internalAdapter.updateInvoice(
					data.invoice_id,
					{ payment_intent_id: target.id },
				);
				return {
					paymentIntent: target,
					created: !adopted,
					linkedInvoice,
					superseded,
				};
			},
			event: (result) =>
				result?.created
					? {
							type: EventsEnum.PAYMENT_INTENT_CREATED,
							data: { payment_intent: result.paymentIntent },
							object_type: "payment_intent",
							object_id: result.paymentIntent.id,
							api_version: context.version,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CREATED,
								result.paymentIntent.id,
							),
						}
					: null,
		});
		if (!linked.result) return;
		await runCanceledInvoicePaymentIntentEffects(
			context,
			linked.result.superseded,
			"payment_superseded",
		);
		const createdPaymentIntent = linked.result.paymentIntent;
		const linkedInvoice = linked.result.linkedInvoice;
		const paymentIntentCreated = linked.event;

		if (paymentIntentCreated) {
			await runWorkerPostCommitEffects(
				context,
				paymentIntentCreated,
				"payment_intent.created.auto_charge",
				async () => {
					emitEvent(context, {
						type: "payment_intent.created",
						data: buildEventData({
							domain: "payment_intent",
							action: "created",
							resource: createdPaymentIntent,
							apiEvent: getWorkerApiEventMeta(paymentIntentCreated),
						}),
					});

					await internalAdapter.createAuditLog({
						action: AuditAction.CREATE,
						actor_type: AuditActor.SYSTEM,
						object_type: "payment_intent",
						object_id: createdPaymentIntent.id,
						changes: { after: createdPaymentIntent },
						api_version: context.version,
						...getWorkerAuditMetadata(paymentIntentCreated.request_id),
					});
				},
			);
		}

		await runWorkerPostCommitEffects(
			context,
			null,
			"invoice.payment_initiated.auto_charge",
			async () => {
				emitEvent(context, {
					type: "invoice.payment_initiated",
					data: buildEventData({
						domain: "invoice",
						action: "payment_initiated",
						resource: linkedInvoice,
						details: {
							previousStatus: invoice.status,
							payment_intent_id: createdPaymentIntent.id,
						},
					}),
				});

				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "invoice",
					object_id: invoice.id,
					changes: {
						before: invoice,
						after: linkedInvoice,
					},
					api_version: context.version,
					...getWorkerAuditMetadata(`job:${job.id}`),
				});
			},
		);

		if (!(await isUnsentPaymentIntent(internalAdapter, createdPaymentIntent))) {
			return;
		}
		paymentIntent = createdPaymentIntent;
	}

	if (!paymentIntent) {
		return;
	}

	if (paymentIntent.status === PaymentIntentStatus.SUCCEEDED) {
		return;
	}

	if (IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(paymentIntent.status)) {
		return;
	}

	transitionPaymentIntent(paymentIntent.status as PaymentIntentStatus, {
		type: "CONFIRM",
	});
	const preparedAttempt = prepareAutoChargeAttempt(paymentRoute, paymentIntent);

	const confirmRequestId = `job:${job.id}`;
	let stoppedPaymentIntent: CanceledInvoicePaymentIntent | null = null;
	let stopReason: InvoicePaymentCancellationReason =
		"invoice_collection_stopped";
	const paymentIntentConfirmed = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			execute: async () => {
				const confirmed = await internalAdapter.confirmPaymentIntent(
					paymentIntent.id,
					undefined,
					{
						require_auto_advance: true,
						dunning_attempt: data.payment_method_changed
							? undefined
							: (data.dunning_attempt ?? 1),
						prepared: preparedAttempt,
					},
				);
				if (!confirmed && shouldCreatePaymentIntent) {
					const current = await internalAdapter.findInvoiceById(
						data.invoice_id,
					);
					stopReason =
						current &&
						(current.status === InvoiceStatus.OPEN ||
							current.status === InvoiceStatus.UNCOLLECTIBLE) &&
						paymentIntent.amount > current.amount_due
							? "invoice_amount_reduced"
							: "invoice_collection_stopped";
					stoppedPaymentIntent = await cancelUnsentPaymentIntentInTransaction(
						{ adapter, internalAdapter },
						paymentIntent,
						{
							apiVersion: context.version,
							requestId: confirmRequestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(confirmRequestId),
							},
						},
						stopReason,
					);
				}
				const dunningAttempt = data.dunning_attempt;
				if (confirmed && dunningAttempt !== undefined) {
					const current = await internalAdapter.findInvoiceById(
						data.invoice_id,
					);
					if (current && current.attempt_count < dunningAttempt) {
						await internalAdapter.updateInvoicePaymentAttempt(
							stripPrefix(current.id),
							{
								attempt_count: dunningAttempt,
								next_payment_attempt: current.next_payment_attempt,
							},
						);
					}
				}
				return confirmed;
			},
			event: (updatedPaymentIntent) =>
				updatedPaymentIntent
					? {
							type: EventsEnum.PAYMENT_INTENT_UPDATED,
							data: {
								payment_intent: updatedPaymentIntent,
								previous_attributes: { status: paymentIntent.status },
							},
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							api_version: context.version,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_UPDATED,
								`${paymentIntent.id}:confirmed:${updatedPaymentIntent.latest_attempt?.id ?? job.id}`,
							),
						}
					: null,
		},
	);

	const confirmedPaymentIntent = paymentIntentConfirmed.result;
	if (!confirmedPaymentIntent) {
		if (stoppedPaymentIntent) {
			await runCanceledInvoicePaymentIntentEffects(
				context,
				[stoppedPaymentIntent],
				stopReason,
			);
		}
		return;
	}

	await runWorkerPostCommitEffects(
		context,
		paymentIntentConfirmed.event,
		"payment_intent.confirmed.auto_charge",
		async () => {
			emitEvent(context, {
				type: "payment_intent.confirmed",
				data: buildEventData({
					domain: "payment_intent",
					action: "confirmed",
					resource: confirmedPaymentIntent,
					apiEvent: getWorkerApiEventMeta(paymentIntentConfirmed.event),
				}),
			});

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				changes: {
					before: paymentIntent,
					after: confirmedPaymentIntent,
				},
				api_version: context.version,
				...getWorkerAuditMetadata(paymentIntentConfirmed.event?.request_id),
			});
		},
	);

	try {
		await enqueueAttemptSend(
			{ internalAdapter },
			queues,
			paymentRoute,
			confirmedPaymentIntent,
		);
	} catch (error) {
		await recoverWorkerPaymentIntentInitiationFailure(
			adapter,
			internalAdapter,
			paymentIntent.id,
			routeErrorSource(paymentRoute),
		);

		throw error;
	}
};

export const settleExhaustedInvoiceAutoCharge = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	job: Job<InvoiceJobData>,
	cause: unknown,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;
	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) return;
	return runOnRowClock(internalAdapter, invoice.test_clock_id, () =>
		settleExhaustedAutoCharge(context, internalAdapter, adapter, job, cause),
	);
};

const settleExhaustedAutoCharge = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	job: Job<InvoiceJobData>,
	cause: unknown,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "auto_charge" }>;
	const requestId = `job:${job.id}`;
	const error = paymentErrorFromCause(
		context,
		{ provider: "DARAJA" },
		cause,
		now(),
		"payment_initiation_failed",
	);
	const failureOptions = {
		apiVersion: context.version,
		requestId,
		error: { code: error.code, message: error.message },
		dunning: dunningPolicyOf(context),
	};
	const settled = await runWithTransaction(
		adapter,
		async () => {
			await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
			const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
			if (invoice?.status !== InvoiceStatus.OPEN) return null;
			const open = (
				await internalAdapter.findPaymentIntentsByInvoice(invoice.id)
			).filter((intent) =>
				OPEN_INVOICE_PAYMENT_INTENT_STATUSES.includes(
					intent.status as PaymentIntentStatus,
				),
			);
			const linked = open.find(
				(intent) =>
					stripPrefix(intent.id) ===
					stripPrefix(invoice.payment_intent_id ?? ""),
			);
			if (linked) {
				if (!(await isUnsentPaymentIntent(internalAdapter, linked))) {
					return null;
				}
				const priorAttempts =
					await internalAdapter.listPaymentAttemptsForIntent(linked.id);
				if (priorAttempts.length === 0) {
					const canceled = await cancelUnsentPaymentIntentInTransaction(
						{ adapter, internalAdapter },
						linked,
						{
							apiVersion: context.version,
							requestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(requestId),
							},
						},
						"payment_initiation_failed",
					);
					if (!canceled) return null;
					const failure = await recordInvoicePaymentFailure(
						internalAdapter,
						canceled.paymentIntent,
						failureOptions,
					);
					return { canceled, failure };
				}
				if (
					data.payment_method_changed ||
					!invoice.auto_advance ||
					invoice.collection_method !== CollectionMethod.CHARGE_AUTOMATICALLY ||
					invoice.amount_due <= 0
				) {
					return null;
				}
				const failure = await recordUnstartedInvoiceChargeFailure(
					internalAdapter,
					invoice,
					data.dunning_attempt ?? 1,
					failureOptions,
				);
				return { canceled: null, failure };
			}
			if (
				data.payment_method_changed ||
				open.length > 0 ||
				!invoice.auto_advance ||
				invoice.collection_method !== CollectionMethod.CHARGE_AUTOMATICALLY ||
				invoice.amount_due <= 0
			) {
				return null;
			}
			const failure = await recordUnstartedInvoiceChargeFailure(
				internalAdapter,
				invoice,
				data.dunning_attempt ?? 1,
				failureOptions,
			);
			return { canceled: null, failure };
		},
		{ requireTransaction: true },
	);
	if (!settled) return;
	if (settled.canceled) {
		await runCanceledInvoicePaymentIntentEffects(
			context,
			[settled.canceled],
			"payment_initiation_failed",
		);
	}
	await runInvoicePaymentFailureEffects(context, settled.failure);
};

export const handleInvoiceVoid = async (
	context: PaymentContext,
	job: Job<InvoiceJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<InvoiceJobData, { type: "void" }>;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (!invoice) return;

	if (invoice.status === "VOID" || invoice.status === "PAID") return;

	let balanceEvents: InvoiceFinalizationBalance["events"] = [];
	const invoiceVoided = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const voided = await internalAdapter.voidInvoice(data.invoice_id);
			if (!voided) return null;
			const returned = await internalAdapter.returnAppliedInvoiceBalance(
				data.invoice_id,
				{ apiVersion, requestId: `job:${job.id}` },
			);
			balanceEvents = returned?.events ?? [];
			return voided;
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_VOIDED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: data.invoice_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_VOIDED,
							data.invoice_id,
						),
					}
				: null,
	});

	const voidedInvoice = invoiceVoided.result;
	if (!voidedInvoice) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: voidedInvoice, event: invoiceVoided.event },
		scope: "invoice.voided",
		runtimeType: "invoice.voided",
		domain: "invoice",
		action: "voided",
		objectType: "invoice",
		objectId: data.invoice_id,
		before: invoice,
	});
	await runCustomerBalanceEffects(context, { events: balanceEvents });
};

const DUNNING_SWEEP_BATCH_LIMIT = 100;
const MS_PER_DAY = 86_400_000;

export type InvoiceDunningOutcome =
	| "reminded"
	| "uncollectible"
	| "deferred"
	| "skipped";

export const runInvoiceDunningAction = async (
	context: PaymentContext,
	invoice: InvoiceResponse,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
): Promise<InvoiceDunningOutcome> => {
	if (
		invoice.status !== "OPEN" ||
		!invoice.auto_advance ||
		invoice.collection_method !== "SEND_INVOICE" ||
		invoice.due_date === null
	) {
		return "skipped";
	}
	const dueDate = invoice.due_date;

	const { zone, config } = await resolveInvoiceDunningState(
		internalAdapter,
		invoice.id,
		dunningPolicyOf(context),
	);
	const action = planDunningAction({
		dueDate,
		attemptCount: invoice.attempt_count,
		now: Math.floor(now().getTime() / 1000),
		offsetsDays: config.invoiceReminders.offsetsDays,
		uncollectibleAfterDays: config.invoiceReminders.uncollectibleAfterDays,
		snapStage: (at) =>
			Math.floor(
				snapToWindow(new Date(at * 1000), {
					zone,
					invoiceId: stripPrefix(invoice.id),
					config,
				}).getTime() / 1000,
			),
	});

	if (action.kind === "uncollectible") {
		const requestId = "job:invoice_dunning_sweep";
		let paymentInFlight = false;
		const failedIntents: FailedDunningPaymentIntent[] = [];
		const marked = await atomicStateChange(adapter, internalAdapter, {
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockInvoiceWithOwners(invoice.id);
				const linked = await internalAdapter.findPaymentIntentsByInvoice(
					invoice.id,
				);
				paymentInFlight = linked.some((intent) =>
					IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status),
				);
				if (paymentInFlight) return null;
				const uncollectible = await internalAdapter.markUncollectible(
					invoice.id,
				);
				if (!uncollectible) return null;
				const exhaustedIntents = await failInvoiceOpenIntentsInTransaction(
					{
						adapter,
						internalAdapter,
						paymentRegistry: context.paymentRegistry,
					},
					invoice.id,
					{ apiVersion, requestId },
				);
				failedIntents.push(...exhaustedIntents);
				const before = uncollectible.subscription_id
					? await internalAdapter.findSubscriptionById(
							uncollectible.subscription_id,
						)
					: null;
				const after =
					before && canApplySubscriptionEvent(before.status, MARK_UNPAID)
						? await internalAdapter.updateSubscriptionStatus(
								stripPrefix(before.id),
								{ status: transitionSubscription(before.status, MARK_UNPAID) },
								SUBSCRIPTION_MARK_UNPAID_SOURCES,
							)
						: null;
				if (after) {
					await emitCustomerStateChanged(
						{ internalAdapter, version: apiVersion, requestId },
						after.customer_id,
					);
				}
				return {
					invoice: uncollectible,
					unpaid: before && after ? { before, after } : null,
				};
			},
			event: (marking) =>
				marking
					? {
							type: EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
							data: { invoice: marking.invoice },
							object_type: "invoice",
							object_id: invoice.id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE,
								invoice.id,
							),
						}
					: null,
			afterEvent: async ({ result: marking }) =>
				marking?.unpaid
					? internalAdapter.createEvent({
							type: EventsEnum.SUBSCRIPTION_UPDATED,
							data: {
								subscription: marking.unpaid.after,
								previous_attributes: { status: marking.unpaid.before.status },
							},
							object_type: "subscription",
							object_id: stripPrefix(marking.unpaid.after.id),
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_UPDATED,
								`${stripPrefix(marking.unpaid.after.id)}:unpaid:${stripPrefix(invoice.id)}`,
							),
						})
					: null,
		});

		if (paymentInFlight) return "deferred";

		const marking = marked.result;
		if (!marking) return "skipped";

		await runDunningFailedIntentEffects(context, failedIntents);

		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: marking.invoice, event: marked.event },
			scope: "invoice.marked_uncollectible",
			runtimeType: "invoice.marked_uncollectible",
			domain: "invoice",
			action: "marked_uncollectible",
			objectType: "invoice",
			objectId: invoice.id,
			before: invoice,
		});

		if (marking.unpaid) {
			const { before, after } = marking.unpaid;
			await runWorkerResourceTransitionEffects({
				context,
				internalAdapter,
				change: { result: after, event: marked.afterEvent ?? null },
				scope: "subscription.updated.uncollectible",
				runtimeType: "subscription.updated",
				domain: "subscription",
				action: "updated",
				objectType: "subscription",
				objectId: after.id,
				before,
			});
			await revokeBenefitsForScope(context, {
				customerId: after.customer_id,
				subscriptionId: after.id,
			});
		}
		return "uncollectible";
	}

	if (action.kind !== "remind") return "skipped";

	const nextReminder = {
		attempt_count: action.attemptCount,
		next_payment_attempt: action.nextAttemptAt,
	};

	if (!invoice.customer_email) {
		await internalAdapter.updateInvoicePaymentAttempt(invoice.id, nextReminder);
		return "skipped";
	}

	const token = await internalAdapter.findInvoicePaymentToken(invoice.id);
	const paymentLink =
		token && context.baseURL
			? buildInvoicePaymentUrl(context.baseURL, token)
			: undefined;
	if (!paymentLink) {
		context.logger.warn(
			"Skipping dunning reminder: no payment link (missing baseURL or payment token). The invoice cannot be collected over email until this is fixed.",
			{
				invoice: { invoiceId: invoice.id },
				details: {
					hasBaseUrl: Boolean(context.baseURL),
					hasPaymentToken: Boolean(token),
				},
			},
		);
		return "skipped";
	}

	await enqueueEmail(queues, {
		type: "invoice.reminder",
		to: invoice.customer_email,
		customer_id: invoice.customer_id,
		data: {
			invoice_id: invoice.id,
			invoice_number: finalizedInvoiceNumber(invoice),
			amount_due: invoice.amount_due,
			amount_paid: invoice.amount_paid,
			payment_link: paymentLink,
			due_date: dueDate,
			stage: action.stage,
		},
	});

	// Advanced only after enqueue, so a crash re-sends rather than skipping the stage.
	await internalAdapter.updateInvoicePaymentAttempt(invoice.id, nextReminder);
	const reminderEvent = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_PAYMENT_REMINDER,
		data: {
			invoice,
			stage: action.stage,
			attempt: action.attemptCount,
			due_date: dueDate,
		},
		object_type: "invoice",
		object_id: invoice.id,
		api_version: apiVersion,
		request_id: "job:invoice_dunning_sweep",
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_PAYMENT_REMINDER,
			`${stripPrefix(invoice.id)}:${action.attemptCount}`,
		),
	});
	await enqueueWebhookDeliveriesForEvent(reminderEvent, {
		internalAdapter,
		internalQueues: queues,
	});
	return "reminded";
};

export const handleInvoiceDunningSweep = async (
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const nowMs = now().getTime();
	const scanLeadDays = Math.max(
		dunningScanLeadDays(context.dunning.invoiceReminders.offsetsDays),
		(await internalAdapter.hasDunningOverrides())
			? MAX_DUNNING_REMINDER_OFFSET_DAYS
			: 0,
	);
	const before = new Date(nowMs + scanLeadDays * MS_PER_DAY);

	const batch = await internalAdapter.findInvoicesForDunning(
		before,
		DUNNING_SWEEP_BATCH_LIMIT,
	);

	let reminded = 0;
	let uncollectible = 0;
	let deferred = 0;

	for (const invoice of batch) {
		try {
			const outcome = await runInvoiceDunningAction(
				context,
				invoice,
				internalAdapter,
				queues,
				adapter,
				apiVersion,
			);
			if (outcome === "reminded") reminded += 1;
			else if (outcome === "uncollectible") uncollectible += 1;
			else if (outcome === "deferred") deferred += 1;
		} catch (error) {
			context.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					invoice: { invoiceId: invoice.id },
					details: { operation: "invoice_dunning_sweep" },
				},
			);
		}
	}

	return {
		scanned: batch.length,
		processed: batch.length,
		reminded,
		uncollectible,
		deferred,
	};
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

const endScheduledCancellation = async (options: {
	context: PaymentContext;
	job: Job<SubscriptionJobData>;
	internalAdapter: InternalAdapter;
	adapter: DBAdapter;
	queues: InternalQueues;
	apiVersion: ApiVersion;
	subscriptionId: string;
	subscription: SubscriptionResponse;
	scope: string;
	stillDue?: () => Promise<boolean>;
}) => {
	const { context, job, internalAdapter, subscriptionId, subscription } =
		options;
	const requestId = `job:${job.id}`;
	let balanceEffects: CustomerBalanceEffectsInput[] = [];
	let canceledSchedule: RecordedScheduleChange | null = null;

	const subscriptionCanceled = await atomicStateChange(
		options.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					options.apiVersion,
					job,
					subscription,
				);
				if (options.stillDue && !(await options.stillDue())) {
					throw new LostSubscriptionUpdate();
				}
				const canceled = await internalAdapter.cancelSubscription(
					subscriptionId,
					{
						cancel_at_period_end: false,
						prorate: false,
						end_at_period_end: true,
						defer_final_invoice: true,
					},
					{ apiVersion: options.apiVersion, requestId },
				);
				if (!canceled) throw new LostSubscriptionUpdate();
				const {
					proration_credit: _prorationCredit,
					proration_refund: _prorationRefund,
					balance_effects,
					...sub
				} = canceled;
				balanceEffects = balance_effects ? [balance_effects] : [];
				canceledSchedule = await cancelPendingSubscriptionSchedule(
					internalAdapter,
					subscriptionId,
					{ apiVersion: options.apiVersion, requestId: `job:${job.id}` },
				);
				return sub;
			},
			event: (sub) => ({
				type: EventsEnum.SUBSCRIPTION_CANCELED,
				data: { subscription: sub },
				object_type: "subscription",
				object_id: subscriptionId,
				api_version: options.apiVersion,
				request_id: requestId,
				idempotency_key: subscriptionEndedEventIdempotencyKey(
					subscriptionId,
					sub.ended_at,
				),
			}),
		},
	).catch(unlessLostSubscriptionUpdate);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) return false;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: {
			result: canceledSubscription,
			event: subscriptionCanceled.event,
		},
		scope: options.scope,
		runtimeType: "subscription.canceled",
		domain: "subscription",
		action: "canceled",
		objectType: "subscription",
		objectId: subscriptionId,
		before: subscription,
	});

	for (const effects of balanceEffects) {
		await runCustomerBalanceEffects(context, effects);
	}

	if (canceledSchedule) {
		await runScheduleTransitionEffects(context, internalAdapter, {
			change: canceledSchedule,
			customerId: subscription.customer_id,
			subscriptionId,
			scope: "subscription_schedule.canceled.subscription_ended",
		});
	}
	if (canceledSubscription.status === "CANCELED") {
		const finalInvoicePending =
			(await internalAdapter.findSubscriptionRenewalDueAt(subscriptionId)) !==
			null;
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId,
			meterCredits: finalInvoicePending ? "keep" : undefined,
		});
		if (subscription.cancel_at_period_end) {
			const customer = await internalAdapter.findCustomerById(
				subscription.customer_id,
			);
			if (customer?.email) {
				await enqueueEmail(
					options.queues,
					{
						type: "subscription.canceled",
						to: customer.email,
						customer_id: subscription.customer_id,
						data: { subscription_id: subscriptionId },
					},
					{
						jobId: `email-sub-canceled-${stripPrefix(subscriptionId)}-${canceledSubscription.ended_at}`,
					},
				);
			}
		}
	}
	return true;
};

export const handleSubscriptionRenewal = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "renewal" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		renewSubscription(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const billDeferredFinalInvoice = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await lockSubscriptionAndEmitStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription,
			);
			return internalAdapter.createFinalSubscriptionInvoice(subscription.id, {
				apiVersion,
				requestId: `job:${job.id}`,
			});
		},
		event: (final) =>
			final?.invoice
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: final.invoice },
						object_type: "invoice",
						object_id: final.invoice.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							final.invoice.id,
						),
					}
				: null,
	});
	await revokeBenefitsForScope(context, {
		customerId: subscription.customer_id,
		subscriptionId: subscription.id,
		meterCredits: "only",
	});
	if (invoiceCreated.result?.balanceEffects) {
		await runCustomerBalanceEffects(
			context,
			invoiceCreated.result.balanceEffects,
		);
	}
	const invoice = invoiceCreated.result?.invoice;
	if (!invoice) return;
	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.final",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});
	await enqueueInvoiceFinalize(queues, { invoice_id: invoice.id });
};

const billDeferredUsageInvoice = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await lockSubscriptionAndEmitStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription,
			);
			return internalAdapter.createDeferredUsageInvoice(subscription.id, {
				apiVersion,
				requestId: `job:${job.id}`,
			});
		},
		event: (invoice) =>
			invoice
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice },
						object_type: "invoice",
						object_id: invoice.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							invoice.id,
						),
					}
				: null,
	});
	const invoice = invoiceCreated.result;
	if (!invoice) return;
	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.usage",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});
	await enqueueInvoiceFinalize(queues, { invoice_id: invoice.id });
};

const renewSubscription = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "renewal" }
	>;

	const usageDue = await internalAdapter.findSubscriptionUsageInvoiceDue(
		data.subscription_id,
	);
	if (usageDue && usageDue.due_at <= now()) {
		await billDeferredUsageInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		);
	}

	if (
		subscription.status !== "CANCELED" &&
		!RENEWING_SUBSCRIPTION_STATUSES.some(
			(status) => status === subscription.status,
		)
	) {
		return;
	}
	const dueAt = await internalAdapter.findSubscriptionRenewalDueAt(
		data.subscription_id,
	);
	if (!dueAt && subscription.status === "CANCELED") {
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
			meterCredits: "only",
		});
		return;
	}
	if (!dueAt || dueAt > now()) return;
	if (subscription.status === "CANCELED") {
		await billDeferredFinalInvoice(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		);
		return;
	}
	const jobPeriodEnd = Math.floor(Date.parse(data.period_end) / 1000);
	if (subscription.current_period_end !== jobPeriodEnd) return;

	if (subscription.cancel_at_period_end) {
		const ended = await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			queues,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.renewal",
			stillDue: async () => {
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				return (
					locked?.cancel_at_period_end === true &&
					locked.current_period_end === jobPeriodEnd
				);
			},
		});
		if (ended) return;
	}

	let renewedPeriodEnd: number | null = null;
	let scheduleChange: RecordedScheduleTransition | null = null;
	let itemSwap: { result: SubscriptionResponse; event: EventResponse } | null =
		null;

	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const period = await internalAdapter.advanceSubscriptionPeriod(
				data.subscription_id,
				{
					expectedStatuses: RENEWING_SUBSCRIPTION_STATUSES,
					expectedPeriodEnd: jobPeriodEnd,
				},
			);
			if (!period) return null;
			renewedPeriodEnd = period.current_period_end;
			scheduleChange = await applyDueSubscriptionSchedule(
				internalAdapter,
				data.subscription_id,
				new Date(jobPeriodEnd * 1000),
				{ apiVersion, requestId: `job:${job.id}` },
			);
			if (scheduleChange && scheduleChange.outcome !== "failed") {
				const swapped = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				if (swapped) {
					itemSwap = {
						result: swapped,
						event: await internalAdapter.createEvent({
							type: EventsEnum.SUBSCRIPTION_UPDATED,
							data: {
								subscription: swapped,
								previous_attributes: { items: subscription.items },
							},
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: `job:${job.id}`,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_UPDATED,
								`${data.subscription_id}:schedule:${jobPeriodEnd}`,
							),
						}),
					};
				}
			}
			await emitJobStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription.customer_id,
			);
			const usageItems = scheduleChange?.usageItems;
			return internalAdapter.createRenewalInvoice(
				data.subscription_id,
				usageItems
					? { ...period.ended_period, usageItems }
					: period.ended_period,
			);
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: inv.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							inv.id,
						),
					}
				: null,
	});

	const invoice = invoiceCreated.result;

	if (scheduleChange) {
		await runScheduleTransitionEffects(context, internalAdapter, {
			change: scheduleChange,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.renewal",
		});
	}

	if (itemSwap) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: itemSwap,
			scope: "subscription.updated.schedule",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});
	}

	if (invoice) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: invoice, event: invoiceCreated.event },
			scope: "invoice.created.renewal",
			runtimeType: "invoice.created",
			domain: "invoice",
			action: "created",
			objectType: "invoice",
			objectId: invoice.id,
			auditAction: AuditAction.CREATE,
		});

		await enqueueInvoiceFinalize(queues, {
			invoice_id: invoice.id,
		});
	}

	if (renewedPeriodEnd !== null) {
		await scheduleSubscriptionRenewal(
			queues,
			{
				subscription_id: data.subscription_id,
				period_end: new Date(renewedPeriodEnd * 1000).toISOString(),
			},
			new Date(renewedPeriodEnd * 1000),
		);
	}
};

export const handleSubscriptionTrialEnd = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "trial_end" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		endSubscriptionTrial(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const endSubscriptionTrial = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "trial_end" }
	>;

	if (!canApplySubscriptionEvent(subscription.status, TRIAL_END)) return;
	const statusAfterTrial = transitionSubscription(
		subscription.status,
		TRIAL_END,
	);
	if (
		subscription.trial_end !== null &&
		subscription.trial_end * 1000 > now().getTime()
	) {
		return;
	}

	const cancelsWithoutPaymentMethod = async (current: SubscriptionResponse) =>
		current.status === SubscriptionStatus.TRIALING &&
		current.trial_end !== null &&
		current.trial_end * 1000 <= now().getTime() &&
		current.trial_settings.end_behavior.missing_payment_method ===
			TrialMissingPaymentMethod.CANCEL &&
		trialCancelsAtEnd(
			{ ...current, cancel_at_period_end: false },
			Boolean(
				(await requireCustomer(internalAdapter, current.customer_id))
					.default_payment_method,
			),
		);

	if (
		!subscription.cancel_at_period_end &&
		(await cancelsWithoutPaymentMethod(subscription))
	) {
		await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			queues,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.trial_missing_payment_method",
			stillDue: async () => {
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				return locked !== null && (await cancelsWithoutPaymentMethod(locked));
			},
		});
		return;
	}

	if (subscription.cancel_at_period_end) {
		await endScheduledCancellation({
			context,
			job,
			internalAdapter,
			adapter,
			queues,
			apiVersion,
			subscriptionId: data.subscription_id,
			subscription,
			scope: "subscription.canceled.trial_end",
			stillDue: async () => {
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				return (
					locked?.status === SubscriptionStatus.TRIALING &&
					locked.cancel_at_period_end &&
					locked.trial_end !== null &&
					locked.trial_end * 1000 <= now().getTime() &&
					locked.current_period_end === subscription.current_period_end
				);
			},
		});
		return;
	}

	let activatedSubscription: Awaited<
		ReturnType<typeof internalAdapter.findSubscriptionById>
	> = null;
	let trialPeriodEnd: number | null = null;
	let scheduleChange: RecordedScheduleTransition | null = null;

	const invoiceCreated = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const period = await internalAdapter.advanceSubscriptionPeriod(
				data.subscription_id,
				{
					expectedStatuses: SUBSCRIPTION_TRIAL_END_SOURCES,
					newStatus: statusAfterTrial,
					expectedPeriodEnd: subscription.current_period_end,
				},
			);
			if (!period) return null;
			trialPeriodEnd = period.current_period_end;
			scheduleChange = await applyDueSubscriptionSchedule(
				internalAdapter,
				data.subscription_id,
				new Date(subscription.current_period_end * 1000),
				{ apiVersion, requestId: `job:${job.id}` },
			);
			await emitJobStateChanged(
				internalAdapter,
				apiVersion,
				job,
				subscription.customer_id,
			);
			activatedSubscription = await internalAdapter.findSubscriptionById(
				data.subscription_id,
			);
			return internalAdapter.createRenewalInvoice(data.subscription_id, null);
		},
		event: (inv) =>
			inv
				? {
						type: EventsEnum.INVOICE_CREATED,
						data: { invoice: inv },
						object_type: "invoice",
						object_id: inv.id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_CREATED,
							inv.id,
						),
					}
				: null,
		afterEvent: async ({ result }) => {
			if (!result || !activatedSubscription) return null;
			return internalAdapter.createEvent({
				type: EventsEnum.SUBSCRIPTION_UPDATED,
				data: {
					subscription: activatedSubscription,
					previous_attributes:
						scheduleChange && scheduleChange.outcome !== "failed"
							? { status: "TRIALING", items: subscription.items }
							: { status: "TRIALING" },
				},
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: `job:${job.id}`,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_UPDATED,
					`${data.subscription_id}:trial_end`,
				),
			});
		},
	});

	const invoice = invoiceCreated.result;
	if (scheduleChange) {
		await runScheduleTransitionEffects(context, internalAdapter, {
			change: scheduleChange,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.trial_end",
		});
	}
	if (!invoice) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: invoice, event: invoiceCreated.event },
		scope: "invoice.created.trial_end",
		runtimeType: "invoice.created",
		domain: "invoice",
		action: "created",
		objectType: "invoice",
		objectId: invoice.id,
		auditAction: AuditAction.CREATE,
	});

	await enqueueInvoiceFinalize(queues, {
		invoice_id: invoice.id,
	});

	if (activatedSubscription) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: {
				result: activatedSubscription,
				event: invoiceCreated.afterEvent ?? null,
			},
			scope: "subscription.updated.trial_end",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});

		const productIds = [
			...new Set(subscription.items.map((item) => item.price.product_id)),
		];
		if (productIds.length > 0) {
			await grantBenefitsForPurchase(context, {
				customerId: subscription.customer_id,
				productIds,
				subscriptionId: data.subscription_id,
			});
		}
	}

	if (trialPeriodEnd !== null) {
		await scheduleSubscriptionRenewal(
			queues,
			{
				subscription_id: data.subscription_id,
				period_end: new Date(trialPeriodEnd * 1000).toISOString(),
			},
			new Date(trialPeriodEnd * 1000),
		);
	}
};

export const handleSubscriptionDunning = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	token?: string,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		retrySubscriptionPayment(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
			token,
		),
	);
};

const retrySubscriptionPayment = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
	token: string | undefined,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;

	if (subscription.status !== SubscriptionStatus.PAST_DUE) return;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (invoice?.status !== InvoiceStatus.OPEN || invoice.amount_due <= 0) return;

	const attempt = invoice.attempt_count + 1;
	if (attempt <= data.max_attempts && attempt !== data.attempt) return;
	const dunningState = await resolveInvoiceDunningState(
		internalAdapter,
		invoice.id,
		dunningPolicyOf(context),
	);
	const startedAt = now();
	const episodeEnd = dunningState.startedAt
		? dunningEpisodeEnd(dunningState.startedAt, dunningState.config)
		: null;
	if (
		attempt > data.max_attempts ||
		(episodeEnd !== null && startedAt.getTime() >= episodeEnd.getTime())
	) {
		const { endAction } = dunningState.config;
		if (endAction === "PAST_DUE") {
			if (
				invoice.next_payment_attempt === null &&
				invoice.attempt_count >= data.max_attempts
			) {
				return;
			}
			const requestId = `job:${job.id}`;
			const failedIntents = await runWithTransaction(
				adapter,
				async () => {
					await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
					const exhausted = await failInvoiceOpenIntentsInTransaction(
						{
							adapter,
							internalAdapter,
							paymentRegistry: context.paymentRegistry,
						},
						data.invoice_id,
						{ apiVersion, requestId },
					);
					await internalAdapter.updateInvoicePaymentAttempt(data.invoice_id, {
						attempt_count: Math.max(invoice.attempt_count, data.max_attempts),
						next_payment_attempt: null,
					});
					return exhausted;
				},
				{ requireTransaction: true },
			);
			await runDunningFailedIntentEffects(context, failedIntents);
			return;
		}
		if (endAction === "CANCEL") {
			await cancelSubscriptionAfterDunning(
				context,
				job,
				internalAdapter,
				adapter,
				apiVersion,
				subscription,
			);
			return;
		}
		const requestId = `job:${job.id}`;
		const unpaidStatus = transitionSubscription(
			subscription.status,
			MARK_UNPAID,
		);
		const uncollectible: UncollectibleInvoice[] = [];
		const failedIntents: FailedDunningPaymentIntent[] = [];
		const subscriptionUpdated = await atomicStateChange(
			adapter,
			internalAdapter,
			{
				requireTransaction: true,
				execute: async () => {
					const unpaid = await internalAdapter.updateSubscriptionStatus(
						data.subscription_id,
						{
							status: unpaidStatus,
						},
						DUNNING_EXHAUSTED_UNPAID_SOURCES,
					);
					if (unpaid) {
						await emitJobStateChanged(
							internalAdapter,
							apiVersion,
							job,
							unpaid.customer_id,
						);
						await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
						const exhausted = await failInvoiceOpenIntentsInTransaction(
							{
								adapter,
								internalAdapter,
								paymentRegistry: context.paymentRegistry,
							},
							data.invoice_id,
							{ apiVersion, requestId },
						);
						failedIntents.push(...exhausted);
						const marked = await markInvoiceUncollectibleInTransaction(
							internalAdapter,
							data.invoice_id,
							{
								apiVersion,
								requestId,
								audit: {
									actor_type: AuditActor.SYSTEM,
									...getWorkerAuditMetadata(requestId),
								},
							},
						);
						if (marked) uncollectible.push(marked);
					}
					return unpaid;
				},
				event: (sub) =>
					sub
						? {
								type: EventsEnum.SUBSCRIPTION_UPDATED,
								data: {
									subscription: sub,
									previous_attributes: { status: "PAST_DUE" },
								},
								object_type: "subscription",
								object_id: data.subscription_id,
								api_version: apiVersion,
								request_id: requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.SUBSCRIPTION_UPDATED,
									`${data.subscription_id}:unpaid`,
								),
							}
						: null,
			},
		);

		const unpaidSubscription = subscriptionUpdated.result;
		if (!unpaidSubscription) return;

		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: { result: unpaidSubscription, event: subscriptionUpdated.event },
			scope: "subscription.updated.dunning",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});

		await runDunningFailedIntentEffects(context, failedIntents);
		await runDunningUncollectibleEffects(context, uncollectible);

		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
		});

		if (!dunningState.config.emails.unpaid) return;
		const customer = await internalAdapter.findCustomerById(
			subscription.customer_id,
		);
		if (!customer?.email) return;
		await enqueueEmail(
			queues,
			{
				type: "subscription.unpaid",
				to: customer.email,
				customer_id: subscription.customer_id,
				data: {
					subscription_id: data.subscription_id,
					invoice_id: invoice.id,
					invoice_number: finalizedInvoiceNumber(invoice),
					amount_due: invoice.amount_due,
					payment_link: await invoicePaymentLink(context, invoice.id),
					max_attempts: data.max_attempts,
				},
			},
			{
				jobId: `email-sub-unpaid-${stripPrefix(data.subscription_id)}-${stripPrefix(invoice.id)}`,
			},
		);
		return;
	}

	const retryAt = planNextRetry({
		code: null,
		attempt,
		failedAt: startedAt,
		firstFailureAt: dunningState.startedAt ?? startedAt,
		zone: dunningState.zone,
		invoiceId: stripPrefix(invoice.id),
		config: dunningState.config,
	});
	const fallbackAttemptAt = Math.floor(
		(
			retryAt.nextAttemptAt ?? dunningEndAt(retryAt.episodeEnd, startedAt)
		).getTime() / 1000,
	);

	if (!invoice.auto_advance) {
		const spent = await internalAdapter.updateInvoicePaymentAttempt(
			data.invoice_id,
			{
				attempt_count: retryAt.nextAttemptAt ? attempt : data.max_attempts,
				next_payment_attempt: fallbackAttemptAt,
			},
		);
		await settleCloseRetryReminder(internalAdapter, spent, dunningState.config);
		await scheduleDunningFollowUps(
			context,
			queues,
			data.subscription_id,
			spent,
		);
		return;
	}

	const promptWindow = {
		zone: dunningState.zone,
		invoiceId: stripPrefix(invoice.id),
		config: dunningState.config,
	};
	const windowAt = deferPastFullPromptDay(
		snapToWindow(startedAt, promptWindow),
		{
			...promptWindow,
			sentPrompts: await findSentPromptTimes(
				internalAdapter,
				stripPrefix(invoice.id),
			),
		},
	);
	if (windowAt.getTime() > startedAt.getTime()) {
		const lastChance =
			episodeEnd !== null && windowAt.getTime() >= episodeEnd.getTime();
		const deferred = await internalAdapter.updateInvoicePaymentAttempt(
			data.invoice_id,
			{
				attempt_count: lastChance
					? Math.max(invoice.attempt_count, data.max_attempts)
					: invoice.attempt_count,
				next_payment_attempt: Math.floor(
					(lastChance && episodeEnd ? episodeEnd : windowAt).getTime() / 1000,
				),
			},
		);
		if (lastChance) {
			await scheduleDunningFollowUps(
				context,
				queues,
				data.subscription_id,
				deferred,
			);
			return;
		}
		if (subscription.test_clock_id) return;
		await job.moveToDelayed(windowAt.getTime(), token);
		throw delayedError();
	}

	await internalAdapter.updateInvoicePaymentAttempt(data.invoice_id, {
		attempt_count: invoice.attempt_count,
		next_payment_attempt: fallbackAttemptAt,
	});

	await enqueueInvoiceDunningCharge(
		queues,
		{
			invoice_id: data.invoice_id,
			payment_intent_id: invoice.payment_intent_id ?? undefined,
			dunning_attempt: attempt,
		},
		data.attempt,
	);
};

interface FailedDunningPaymentIntent {
	paymentIntent: PaymentIntentResponse;
	previousStatus: PaymentIntentStatus;
	event: EventResponse;
}

const failInvoiceOpenIntentsInTransaction = async (
	stores: {
		adapter: DBAdapter;
		internalAdapter: InternalAdapter;
		paymentRegistry?: PaymentErrorRegistry;
	},
	invoiceId: string,
	writer: { apiVersion: ApiVersion; requestId: string },
): Promise<FailedDunningPaymentIntent[]> => {
	const { adapter, internalAdapter } = stores;
	const linked = await internalAdapter.findPaymentIntentsByInvoice(invoiceId);
	if (
		linked.some((intent) =>
			IN_FLIGHT_PAYMENT_INTENT_STATUSES.includes(intent.status),
		)
	) {
		return [];
	}
	const failedIntents: FailedDunningPaymentIntent[] = [];
	for (const intent of linked) {
		if (!DUNNING_EXHAUSTED_FAILABLE_STATUSES.includes(intent.status)) continue;
		await internalAdapter.lockPaymentIntent(intent.id);
		const failed = await internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			DUNNING_EXHAUSTED_FAILABLE_STATUSES,
			{ status: PaymentIntentStatus.FAILED },
		);
		if (!failed) continue;
		await closeLiveAttempts({ adapter, internalAdapter }, intent.id, "FAIL");
		const refreshed =
			(await internalAdapter.findPaymentIntentById(failed.id)) ?? failed;
		const intentState = await readIntentProviderState(
			internalAdapter,
			refreshed.id,
		);
		const failureError =
			intentState.last_error ??
			paymentErrorForOwner(
				stores.paymentRegistry ?? { errorWording: () => undefined },
				{
					provider: intentState.provider,
					network: refreshed.latest_attempt?.network,
				},
				"unknown_error",
				realClock.now(),
			);
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PAYMENT_INTENT_FAILED,
			data: { payment_intent: refreshed, error: failureError },
			object_type: "payment_intent",
			object_id: refreshed.id,
			api_version: writer.apiVersion,
			request_id: writer.requestId,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PAYMENT_INTENT_FAILED,
				`${refreshed.id}:dunning_exhausted`,
			),
		});
		await internalAdapter.createAuditLog({
			action: AuditAction.UPDATE,
			actor_type: AuditActor.SYSTEM,
			object_type: "payment_intent",
			object_id: stripPrefix(refreshed.id),
			changes: {
				before: { status: intent.status },
				after: { status: PaymentIntentStatus.FAILED },
			},
			api_version: writer.apiVersion,
			...getWorkerAuditMetadata(writer.requestId),
		});
		failedIntents.push({
			paymentIntent: refreshed,
			previousStatus: intent.status,
			event,
		});
	}
	return failedIntents;
};

const runDunningFailedIntentEffects = async (
	context: PaymentContext,
	failedIntents: FailedDunningPaymentIntent[],
) => {
	for (const failed of failedIntents) {
		await runWorkerPostCommitEffects(
			context,
			failed.event,
			"payment_intent.failed.dunning",
			async () => {
				emitEvent(context, {
					type: "payment_intent.failed",
					data: buildEventData({
						domain: "payment_intent",
						action: "failed",
						outcome: "failed",
						resource: failed.paymentIntent,
						apiEvent: getWorkerApiEventMeta(failed.event),
						details: { previousStatus: failed.previousStatus },
					}),
				});
			},
		);
	}
};

const runDunningUncollectibleEffects = async (
	context: PaymentContext,
	uncollectible: UncollectibleInvoice[],
) => {
	for (const marked of uncollectible) {
		await runWorkerPostCommitEffects(
			context,
			marked.event,
			"invoice.marked_uncollectible.dunning",
			async () => {
				emitEvent(context, {
					type: "invoice.marked_uncollectible",
					data: buildEventData({
						domain: "invoice",
						action: "marked_uncollectible",
						resource: marked.invoice,
						apiEvent: getWorkerApiEventMeta(marked.event),
						details: { previousStatus: marked.previousStatus },
					}),
				});
			},
		);
		await runCanceledInvoicePaymentIntentEffects(
			context,
			marked.paymentIntents,
			"invoice_marked_uncollectible",
		);
	}
};

const cancelSubscriptionAfterDunning = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning" }
	>;
	const requestId = `job:${job.id}`;
	const uncollectible: UncollectibleInvoice[] = [];
	const failedIntents: FailedDunningPaymentIntent[] = [];
	let balanceEffects: CustomerBalanceEffectsInput[] = [];
	let canceledSchedule: RecordedScheduleChange | null = null;

	const subscriptionCanceled = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					apiVersion,
					job,
					subscription,
				);
				const locked = await internalAdapter.findSubscriptionById(
					data.subscription_id,
				);
				if (locked?.status !== SubscriptionStatus.PAST_DUE) {
					throw new LostSubscriptionUpdate();
				}
				const canceled = await internalAdapter.cancelSubscription(
					data.subscription_id,
					{ cancel_at_period_end: false, prorate: false },
					{ apiVersion, requestId },
				);
				if (!canceled) throw new LostSubscriptionUpdate();
				const {
					proration_credit: _prorationCredit,
					proration_refund: _prorationRefund,
					balance_effects,
					...sub
				} = canceled;
				balanceEffects = balance_effects ? [balance_effects] : [];
				canceledSchedule = await cancelPendingSubscriptionSchedule(
					internalAdapter,
					data.subscription_id,
					{ apiVersion, requestId },
				);
				await internalAdapter.lockInvoiceWithOwners(data.invoice_id);
				const exhausted = await failInvoiceOpenIntentsInTransaction(
					{
						adapter,
						internalAdapter,
						paymentRegistry: context.paymentRegistry,
					},
					data.invoice_id,
					{ apiVersion, requestId },
				);
				failedIntents.push(...exhausted);
				const marked = await markInvoiceUncollectibleInTransaction(
					internalAdapter,
					data.invoice_id,
					{
						apiVersion,
						requestId,
						audit: {
							actor_type: AuditActor.SYSTEM,
							...getWorkerAuditMetadata(requestId),
						},
					},
				);
				if (marked) uncollectible.push(marked);
				return sub;
			},
			event: (sub) => ({
				type: EventsEnum.SUBSCRIPTION_CANCELED,
				data: { subscription: sub },
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_CANCELED,
					data.subscription_id,
				),
			}),
		},
	).catch(unlessLostSubscriptionUpdate);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: {
			result: canceledSubscription,
			event: subscriptionCanceled.event,
		},
		scope: "subscription.canceled.dunning",
		runtimeType: "subscription.canceled",
		domain: "subscription",
		action: "canceled",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	for (const effects of balanceEffects) {
		await runCustomerBalanceEffects(context, effects);
	}

	if (canceledSchedule) {
		await runScheduleTransitionEffects(context, internalAdapter, {
			change: canceledSchedule,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.canceled.subscription_ended",
		});
	}

	await runDunningFailedIntentEffects(context, failedIntents);
	await runDunningUncollectibleEffects(context, uncollectible);

	await revokeBenefitsForScope(context, {
		customerId: subscription.customer_id,
		subscriptionId: data.subscription_id,
	});
};

export const enqueueDueSubscriptionDunning = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
	config: ResolvedDunningConfig = DEFAULT_DUNNING_CONFIG,
) => {
	const candidates =
		await internalAdapter.findSubscriptionsDueForDunning(limit);
	const nowMs = now().getTime();
	for (const candidate of candidates) {
		const maxAttempts = maxDunningAttempts(
			applyDunningOverride(config, candidate.dunning),
		);
		await requeueSubscriptionDunning(
			queues,
			{
				subscription_id: candidate.subscription_id,
				invoice_id: candidate.invoice_id,
				attempt: Math.min(candidate.attempt_count + 1, maxAttempts + 1),
				max_attempts: maxAttempts,
			},
			Math.max(0, (candidate.next_payment_attempt?.getTime() ?? nowMs) - nowMs),
		);
	}
	const reminders = await internalAdapter.findInvoicesDueForDunningReminder(
		config,
		limit,
	);
	for (const reminder of reminders) {
		await scheduleDunningReminder(
			queues,
			{
				subscription_id: reminder.subscription_id,
				invoice_id: reminder.invoice_id,
				attempt: reminder.attempt,
			},
			reminder.remind_at,
		);
	}
	return { due: candidates.length, enqueued: candidates.length };
};

export const handleSubscriptionDunningReminder = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning_reminder" }
	>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		sendDunningReminder(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const sendDunningReminder = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "dunning_reminder" }
	>;

	if (subscription.status !== SubscriptionStatus.PAST_DUE) return;

	const invoice = await internalAdapter.findInvoiceById(data.invoice_id);
	if (invoice?.status !== InvoiceStatus.OPEN) return;
	const dunningState = await resolveInvoiceDunningState(
		internalAdapter,
		invoice.id,
		dunningPolicyOf(context),
	);
	const { config } = dunningState;
	const maxAttempts = maxDunningAttempts(config);
	if (
		invoice.attempt_count + 1 !== data.attempt ||
		data.attempt > maxAttempts ||
		invoice.next_payment_attempt === null ||
		invoice.next_payment_attempt * 1000 <= now().getTime()
	) {
		return;
	}
	if (
		dunningState.startedAt &&
		invoice.next_payment_attempt * 1000 >=
			dunningEpisodeEnd(dunningState.startedAt, config).getTime()
	) {
		return;
	}
	const nextPaymentAttempt = invoice.next_payment_attempt;
	const finalAttempt = data.attempt === maxAttempts;
	const requestId = `job:${job.id}`;
	const claimed = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: () =>
			internalAdapter.claimInvoiceDunningReminder(
				stripPrefix(invoice.id),
				data.attempt,
			),
		event: (claimedInvoice) =>
			claimedInvoice
				? {
						type: EventsEnum.INVOICE_PAYMENT_RETRY_UPCOMING,
						data: {
							invoice: claimedInvoice,
							attempt: data.attempt,
							max_attempts: maxAttempts,
							next_payment_attempt: nextPaymentAttempt,
							final_attempt: finalAttempt,
						},
						object_type: "invoice",
						object_id: stripPrefix(invoice.id),
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.INVOICE_PAYMENT_RETRY_UPCOMING,
							`${stripPrefix(invoice.id)}:${data.attempt}`,
						),
					}
				: null,
	});
	const reminded = claimed.result;
	if (!reminded) return;

	await runWorkerPostCommitEffects(
		context,
		claimed.event,
		"invoice.payment_retry_upcoming",
		async () => {
			emitEvent(context, {
				type: "invoice.payment_retry_upcoming",
				data: buildEventData({
					domain: "invoice",
					action: "payment_retry_upcoming",
					outcome: "info",
					resource: reminded,
					apiEvent: getWorkerApiEventMeta(claimed.event),
					details: {
						attempt: data.attempt,
						max_attempts: maxAttempts,
						next_payment_attempt: nextPaymentAttempt,
						final_attempt: finalAttempt,
					},
				}),
			});
		},
	);

	if (!config.emails.retryUpcoming) return;
	const customer = await internalAdapter.findCustomerById(reminded.customer_id);
	if (!customer?.email) return;
	const { zone } = dunningState;
	await enqueueEmail(
		queues,
		{
			type: "invoice.payment_retry_upcoming",
			to: customer.email,
			customer_id: reminded.customer_id,
			data: {
				invoice_id: reminded.id,
				invoice_number: finalizedInvoiceNumber(reminded),
				amount_due: reminded.amount_due,
				payment_link: await invoicePaymentLink(context, reminded.id),
				attempt: data.attempt,
				max_attempts: maxAttempts,
				next_attempt_at: nextPaymentAttempt,
				time_zone: zone,
				final_attempt: finalAttempt,
				auto_charge: reminded.auto_advance,
			},
		},
		{
			jobId: `email-retry-upcoming-${stripPrefix(reminded.id)}-${data.attempt}`,
		},
	);
};

export const handleSubscriptionCancel = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "cancel" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		cancelSubscriptionJob(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const cancelSubscriptionJob = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "cancel" }>;

	if (subscription.status === "CANCELED") return;

	const requestId = `job:${job.id}`;
	let voidedInvoices: VoidedInvoice[] = [];
	let balanceEffects: CustomerBalanceEffectsInput[] = [];
	let canceledSchedule: RecordedScheduleChange | null = null;
	const subscriptionCanceled = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction:
				subscription.status === SubscriptionStatus.INCOMPLETE ||
				(!data.cancel_at_period_end &&
					subscription.status !== SubscriptionStatus.TRIALING),
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					apiVersion,
					job,
					subscription,
				);
				const canceled = await internalAdapter.cancelSubscription(
					data.subscription_id,
					{ cancel_at_period_end: data.cancel_at_period_end, prorate: false },
					{ apiVersion, requestId },
				);
				if (!canceled) throw new LostSubscriptionUpdate();
				const {
					proration_credit: _prorationCredit,
					proration_refund: _prorationRefund,
					balance_effects,
					...sub
				} = canceled;
				balanceEffects = balance_effects ? [balance_effects] : [];
				if (subscription.status === SubscriptionStatus.INCOMPLETE) {
					voidedInvoices = await voidSubscriptionInvoicesInTransaction(
						internalAdapter,
						data.subscription_id,
						{
							apiVersion,
							requestId,
							audit: {
								actor_type: AuditActor.SYSTEM,
								...getWorkerAuditMetadata(requestId),
							},
						},
					);
				}
				if (sub.status === SubscriptionStatus.CANCELED) {
					canceledSchedule = await cancelPendingSubscriptionSchedule(
						internalAdapter,
						data.subscription_id,
						{ apiVersion, requestId },
					);
				}
				return sub;
			},
			event: (sub) =>
				sub.status === SubscriptionStatus.CANCELED
					? {
							type: EventsEnum.SUBSCRIPTION_CANCELED,
							data: { subscription: sub },
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: subscriptionEndedEventIdempotencyKey(
								data.subscription_id,
								sub.ended_at,
							),
						}
					: {
							type: EventsEnum.SUBSCRIPTION_UPDATED,
							data: {
								subscription: sub,
								previous_attributes: {
									cancel_at_period_end: subscription.cancel_at_period_end,
									canceled_at: subscription.canceled_at,
									cancel_at: subscription.cancel_at,
								},
							},
							object_type: "subscription",
							object_id: data.subscription_id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.SUBSCRIPTION_UPDATED,
								data.subscription_id,
							),
						},
		},
	).catch(unlessLostSubscriptionUpdate);

	const canceledSubscription = subscriptionCanceled.result;
	if (!canceledSubscription) {
		const current = await internalAdapter.findSubscriptionById(
			data.subscription_id,
		);
		if (!current || current.status === SubscriptionStatus.CANCELED) return;

		const refusal = new ApiError(
			`Subscription '${data.subscription_id}' is '${current.status}' and cannot be canceled ${data.cancel_at_period_end ? "at period end" : "now"}`,
			"INVALID_STATUS_TRANSITION",
			409,
			{ status: current.status },
		);
		emitEvent(context, {
			type: "subscription.cancel_failed",
			data: buildEventData({
				domain: "subscription",
				action: "cancel_failed",
				outcome: "failed",
				resource: { id: data.subscription_id },
				details: {
					status: current.status,
					cancelAtPeriodEnd: data.cancel_at_period_end,
					reason: data.reason,
				},
				error: getErrorMeta(refusal),
			}),
		});
		throw unrecoverableError(refusal.message);
	}

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: canceledSubscription, event: subscriptionCanceled.event },
		scope: "subscription.canceled",
		runtimeType:
			canceledSubscription.status === SubscriptionStatus.CANCELED
				? "subscription.canceled"
				: "subscription.updated",
		domain: "subscription",
		action:
			canceledSubscription.status === SubscriptionStatus.CANCELED
				? "canceled"
				: "updated",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	if (canceledSchedule) {
		await runScheduleTransitionEffects(context, internalAdapter, {
			change: canceledSchedule,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.canceled.subscription_ended",
		});
	}

	for (const voided of voidedInvoices) {
		await runVoidedInvoiceEffects(context, voided);
	}

	for (const effects of balanceEffects) {
		await runCustomerBalanceEffects(context, effects);
	}

	if (canceledSubscription.status === "CANCELED") {
		await revokeBenefitsForScope(context, {
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
		});
	}

	const customer = await requireCustomer(
		internalAdapter,
		subscription.customer_id,
	);

	await enqueueEmail(
		queues,
		canceledSubscription.status === SubscriptionStatus.CANCELED
			? {
					type: "subscription.canceled",
					to: customer.email,
					customer_id: subscription.customer_id,
					data: {
						subscription_id: data.subscription_id,
						reason: data.reason,
					},
				}
			: {
					type: "subscription.cancel_scheduled",
					to: customer.email,
					customer_id: subscription.customer_id,
					data: {
						subscription_id: data.subscription_id,
						cancel_at:
							canceledSubscription.cancel_at ??
							canceledSubscription.current_period_end,
						time_zone: canceledSubscription.billing_time_zone,
						reason: data.reason,
					},
				},
	);
};

export const enqueueDueIncompleteExpiries = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
) => {
	const due = await internalAdapter.findIncompleteSubscriptionsToExpire(
		new Date(now().getTime() - INCOMPLETE_SUBSCRIPTION_EXPIRY_MS),
		limit,
	);
	for (const subscriptionId of due) {
		await enqueueSubscriptionIncompleteExpiry(queues, {
			subscription_id: subscriptionId,
		});
	}
	return { due: due.length, enqueued: due.length };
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

export const handleSubscriptionIncompleteExpiry = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "incomplete_expiry" }
	>;
	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		expireIncompleteSubscription(
			context,
			job,
			internalAdapter,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const expireIncompleteSubscription = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	if (subscription.status !== SubscriptionStatus.INCOMPLETE) return "skipped";
	if (
		now().getTime() <
		subscription.current_period_start * 1000 + INCOMPLETE_SUBSCRIPTION_EXPIRY_MS
	) {
		return "skipped";
	}
	const expiredStatus = transitionSubscription(subscription.status, {
		type: "EXPIRE",
	});

	const subscriptionId = stripPrefix(subscription.id);
	const requestId = `job:${job.id}`;
	let voidedInvoices: VoidedInvoice[] = [];
	const expired = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await internalAdapter.lockSubscription(subscriptionId);
			const after = await internalAdapter.updateSubscriptionStatus(
				subscriptionId,
				{
					status: expiredStatus,
					ended_at: getCurrentUnixTimestamp(),
				},
				SUBSCRIPTION_EXPIRE_SOURCES,
			);
			if (!after) return null;
			await emitJobStateChanged(
				internalAdapter,
				apiVersion,
				job,
				after.customer_id,
			);
			voidedInvoices = await voidSubscriptionInvoicesInTransaction(
				internalAdapter,
				subscriptionId,
				{
					apiVersion,
					requestId,
					audit: {
						actor_type: AuditActor.SYSTEM,
						...getWorkerAuditMetadata(requestId),
					},
				},
			);
			return after;
		},
		event: (after) =>
			after
				? {
						type: EventsEnum.SUBSCRIPTION_UPDATED,
						data: {
							subscription: after,
							previous_attributes: { status: SubscriptionStatus.INCOMPLETE },
						},
						object_type: "subscription",
						object_id: subscriptionId,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.SUBSCRIPTION_UPDATED,
							`${subscriptionId}:incomplete_expired`,
						),
					}
				: null,
	}).catch((error: unknown) => {
		if (
			error instanceof ApiError &&
			error.errorCode === "PAYMENT_IN_PROGRESS"
		) {
			return null;
		}
		throw error;
	});
	if (!expired) return "deferred";
	const expiredSubscription = expired.result;
	if (!expiredSubscription) return "skipped";

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: expiredSubscription, event: expired.event },
		scope: "subscription.updated.incomplete_expired",
		runtimeType: "subscription.updated",
		domain: "subscription",
		action: "updated",
		objectType: "subscription",
		objectId: subscriptionId,
		before: subscription,
	});
	for (const voided of voidedInvoices) {
		await runVoidedInvoiceEffects(context, voided);
	}
	await revokeBenefitsForScope(context, {
		customerId: subscription.customer_id,
		subscriptionId: subscription.id,
	});
	return "expired";
};

export const handleSubscriptionPause = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "pause" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	if (!canApplySubscriptionEvent(subscription.status, { type: "PAUSE" })) {
		return;
	}

	const subscriptionPaused = await atomicStateChange(adapter, internalAdapter, {
		execute: async () => {
			const paused = await internalAdapter.pauseSubscription(
				data.subscription_id,
			);
			if (paused) {
				await emitJobStateChanged(
					internalAdapter,
					apiVersion,
					job,
					paused.customer_id,
				);
			}
			return paused;
		},
		event: (sub) =>
			sub
				? {
						type: EventsEnum.SUBSCRIPTION_PAUSED,
						data: { subscription: sub },
						object_type: "subscription",
						object_id: data.subscription_id,
						api_version: apiVersion,
						request_id: `job:${job.id}`,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.SUBSCRIPTION_PAUSED,
							data.subscription_id,
						),
					}
				: null,
	});

	const pausedSubscription = subscriptionPaused.result;
	if (!pausedSubscription) return;

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: pausedSubscription, event: subscriptionPaused.event },
		scope: "subscription.paused",
		runtimeType: "subscription.paused",
		domain: "subscription",
		action: "paused",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});
	await revokeBenefitsForScope(context, {
		customerId: subscription.customer_id,
		subscriptionId: subscription.id,
		meterCredits: "keep",
	}).catch((error: unknown) => {
		context.logger.error(
			error instanceof Error ? error : new Error(String(error)),
			{
				details: {
					operation: "benefit_revoke_after_pause_failed",
					subscriptionId: subscription.id,
				},
			},
		);
	});
};

const sweepCursorSchema = z.object({ id: z.string().min(1) });

const warnSweepCursorFailure = (
	context: PaymentContext,
	sweep: string,
	action: "cursor_read_failed" | "cursor_write_failed",
	message: string,
	error: unknown,
) => {
	context.logger.warn(message, {
		domain: "queue",
		action: `${sweep}.${action}`,
		outcome: "degraded",
		error:
			error instanceof Error
				? { name: error.name, message: error.message }
				: { message: String(error) },
		details: { operation: `${sweep}_sweep` },
	});
};

export const sweepDueRows = async <T extends { id: string }>(
	context: PaymentContext,
	sweep: string,
	limit: number,
	find: (page: SweepPage) => Promise<T[]>,
	enqueue: (row: T) => Promise<unknown>,
) => {
	const { redis } = context.options;
	const key = `sweep:${sweep}:cursor`;
	let after: string | undefined;
	try {
		after = sweepCursorSchema.safeParse(await redis.get(key)).data?.id;
	} catch (error) {
		warnSweepCursorFailure(
			context,
			sweep,
			"cursor_read_failed",
			"A sweep could not read its saved position; this run starts from the first due row",
			error,
		);
	}
	const page = await find({ limit, after });
	for (const row of page) {
		await enqueue(row);
	}
	const last = page.at(-1);
	try {
		if (last && page.length >= limit) {
			await redis.set(key, { id: stripPrefix(last.id) });
		} else {
			await redis.del(key);
		}
	} catch (error) {
		warnSweepCursorFailure(
			context,
			sweep,
			"cursor_write_failed",
			"A sweep could not save its position; the next run starts from the last saved position",
			error,
		);
	}
	return { due: page.length, enqueued: page.length };
};

export const enqueueDueSubscriptionResumes = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit: number,
) => {
	const due = await internalAdapter.findPausedSubscriptionsToResume(now());
	const batch = due.slice(0, limit);
	for (const subscription of batch) {
		await requeueSubscriptionResume(
			queues,
			{ subscription_id: subscription.id },
			subscription.resumes_at,
		);
	}
	return { due: due.length, enqueued: batch.length };
};

export const handleSubscriptionResume = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "resume" }>;

	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	return runOnRowClock(internalAdapter, subscription.test_clock_id, () =>
		resumePausedSubscription(
			context,
			job,
			internalAdapter,
			queues,
			adapter,
			apiVersion,
			subscription,
		),
	);
};

const resumePausedSubscription = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
	subscription: SubscriptionResponse,
) => {
	const { data } = job.data as Extract<SubscriptionJobData, { type: "resume" }>;

	if (subscription.status !== "PAUSED") return;
	if (
		subscription.resumes_at === null ||
		subscription.resumes_at > getCurrentUnixTimestamp()
	) {
		return;
	}

	const subscriptionResumed = await atomicStateChange(
		adapter,
		internalAdapter,
		{
			requireTransaction:
				subscription.current_period_end <= getCurrentUnixTimestamp() &&
				!subscription.cancel_at_period_end,
			execute: async () => {
				await lockSubscriptionAndEmitStateChanged(
					internalAdapter,
					apiVersion,
					job,
					subscription,
				);
				const outcome = await resumeSubscriptionInTransaction(
					internalAdapter,
					data.subscription_id,
					ProrationBehavior.NONE,
					{
						apiVersion,
						requestId: `job:${job.id}`,
						audit: {
							actor_type: AuditActor.SYSTEM,
							...getWorkerAuditMetadata(`job:${job.id}`),
						},
					},
				);
				if (!outcome) throw new LostSubscriptionUpdate();
				return outcome;
			},
			event: (resumed) => ({
				type: EventsEnum.SUBSCRIPTION_RESUMED,
				data: { subscription: resumed.subscription },
				object_type: "subscription",
				object_id: data.subscription_id,
				api_version: apiVersion,
				request_id: `job:${job.id}`,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_RESUMED,
					data.subscription_id,
				),
			}),
		},
	).catch(unlessLostSubscriptionUpdate);

	const resumed = subscriptionResumed.result;
	if (!resumed) return;

	if (resumed.scheduleChange) {
		await runScheduleTransitionEffects(context, internalAdapter, {
			change: resumed.scheduleChange,
			customerId: subscription.customer_id,
			subscriptionId: data.subscription_id,
			scope: "subscription_schedule.resume",
		});
	}
	if (resumed.itemSwap) {
		await runWorkerResourceTransitionEffects({
			context,
			internalAdapter,
			change: resumed.itemSwap,
			scope: "subscription.updated.schedule.resume",
			runtimeType: "subscription.updated",
			domain: "subscription",
			action: "updated",
			objectType: "subscription",
			objectId: data.subscription_id,
			before: subscription,
		});
	}

	await runWorkerResourceTransitionEffects({
		context,
		internalAdapter,
		change: { result: resumed.subscription, event: subscriptionResumed.event },
		scope: "subscription.resumed",
		runtimeType: "subscription.resumed",
		domain: "subscription",
		action: "resumed",
		objectType: "subscription",
		objectId: data.subscription_id,
		before: subscription,
	});

	await syncSubscriptionBenefits(context, {
		customerId: subscription.customer_id,
		subscriptionId: subscription.id,
	}).catch((error: unknown) => {
		context.logger.error(
			error instanceof Error ? error : new Error(String(error)),
			{
				details: {
					operation: "benefit_sync_after_resume_failed",
					subscriptionId: subscription.id,
				},
			},
		);
	});
	await startRestartedPeriod(context, queues, resumed);
	if (subscriptionResumed.event) {
		await requeueHeldCollection(
			internalAdapter,
			queues,
			data.subscription_id,
			subscriptionResumed.event.id,
		);
	}
};
