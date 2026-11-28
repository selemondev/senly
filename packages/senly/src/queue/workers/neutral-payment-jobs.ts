import { createHash } from "node:crypto";

import { ApiError } from "@senly/errors";
import { createWorkerLog } from "@senly/logger";
import {
	canTransitionProviderRequest,
	ProviderRequestStatus,
	transitionProviderRequest,
	x402PaymentLifecycle,
} from "@senly/machines";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { payoutLifecycle } from "@senly/machines/payout/payout.transition.machine";
import { refundLifecycle } from "@senly/machines/refund/refund.transition.machine";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	money,
	PaymentIntentStatus,
	PayoutStatus,
	RefundStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import * as z from "zod";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { settleCheckoutForCheckoutIntent } from "@/core/checkout/settle-paid-checkout";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { runInSavepoint, runWithTransaction } from "@/core/context";
import {
	currentClock,
	now,
	realClock,
	runWithClock,
} from "@/core/context/clock";
import {
	applyBalanceToInvoice,
	BALANCE_FUNDING_INTENT_KIND,
	type CustomerBalanceApplication,
	creditBalance,
	lockCustomer,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import {
	attemptNextAction,
	formatNextAction,
} from "@/core/db/adapters/internal/responses/billing";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { fromBaseUnits, toBaseUnits } from "@/core/payments/asset-amount";
import {
	isLivePaymentAttempt,
	settleUnsolicitedAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import {
	allocateReservationOffset,
	summarizeGroupOffsets,
} from "@/core/payments/attempts/offset-allocator";
import { movePaymentAttempt } from "@/core/payments/attempts/status";
import { matchKeyQuarantineMs } from "@/core/payments/attempts/windows";
import {
	type AttemptFlow,
	networkCurrency,
	type PaymentProviderAdapter,
	type ProviderAsset,
	type ProviderNetwork,
	type StoredFacts,
	type TransferFact,
	transferReceiptKey,
} from "@/core/payments/contract";
import { BALANCE_FUNDING_SUCCEEDABLE_STATUSES } from "@/core/payments/credit-payment-receipt";
import {
	bookDuplicateSuccess,
	runDuplicateSuccessEffects,
} from "@/core/payments/duplicate-success";
import { ingestObservedTransfers } from "@/core/payments/inbound/observed-transfer";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import {
	amountMatchKey,
	authorizationMatchKey,
	isAuthorizationMatchKey,
} from "@/core/payments/match-keys";
import {
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import {
	CURSOR_EXPIRY_LAG_MS,
	DROPPED_RECEIPT_WATCH_GRACE_MS,
	NETWORK_CHECK_HEALTHY_EVERY_MS,
	NETWORK_CHECK_UNHEALTHY_EVERY_MS,
	RECEIPT_RECHECK_AFTER_MS,
} from "@/core/payments/observe/thresholds";
import { readWindowStream } from "@/core/payments/observe/window-stream";
import {
	getOptionalRedis,
	hasWorkerHeartbeat,
} from "@/core/payments/observe/worker-heartbeat";
import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import type { NetworkOwner } from "@/core/payments/payment-method-router";
import {
	paymentErrorForOwner,
	providerResultError,
} from "@/core/payments/provider-errors";
import { recordReceiptAllocation } from "@/core/payments/receipt-allocations";
import {
	AWAITING_RECEIPT_SINCE,
	awaitingReceiptSince,
	isAwaitingReceipt,
	isReceiptWaitOver,
} from "@/core/payments/refund-reversal-claim";
import {
	checkRecordedRefundTransfer,
	recordedRefundRecheckMs,
} from "@/core/payments/refund-transfer-check";
import {
	assertConfirmedSettleCheck,
	countSettleCheck,
	foldSettleChecks,
	UNAVAILABLE_CHECK_RETRY_MS,
} from "@/core/payments/settle-check";
import { settleReceipt } from "@/core/payments/settle-receipt";
import {
	checkX402Facilitator,
	X402_CHECK_TIMEOUT_MS,
	X402_HEALTH_PROVIDER,
} from "@/core/payments/x402/network-health";
import { isRemovedX402Payer } from "@/core/payments/x402/payment-keys";
import {
	voidX402Payment,
	X402_MAX_VALIDITY_MS,
} from "@/core/payments/x402/protect";
import { emitPayoutLifecycle } from "@/core/payouts/lifecycle";
import { returnPayoutBalance } from "@/core/payouts/payout-balance";
import { applyPayoutCheckOutcome } from "@/core/payouts/result";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import type {
	EventResponse,
	PaymentIntentResponse,
	RefundResponse,
} from "@/core/schemas";
import {
	dunningPolicyOf,
	recordInvoicePaymentFailure,
	runInvoicePaymentFailureEffects,
} from "@/core/subscriptions/dunning";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	AttemptCheckJobData,
	AttemptExpireJobData,
	AttemptRemainderJobData,
	AttemptSendJobData,
	InternalQueues,
	NetworkCheckJobData,
	ObserveJobData,
	PaymentJobData,
	PayoutCheckJobData,
	PayoutSendJobData,
	ReceiptRecheckJobData,
	ReceiptVerifyJobData,
	RefundCheckJobData,
	RefundSendJobData,
} from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import type { ApiVersion } from "@/core/utils/version";

import { delayedError } from "../bullmq";
import { UNRESOLVABLE_NETWORK_DELAY_MS } from "../constant";
import {
	attemptCheckJobId,
	enqueueAttemptCheckJob,
	enqueueAttemptRemainderJob,
	enqueueReceiptVerifyJob,
	enqueueRefundCheckJob,
	payoutCheckJobId,
	receiptRecheckJobId,
	receiptVerifyJobId,
	refundCheckJobId,
	scheduleAttemptCheckJob,
	scheduleAttemptExpireJob,
	schedulePayoutCheckJob,
	scheduleReceiptRecheckJob,
	scheduleReceiptVerifyJob,
	scheduleRefundCheckJob,
	upsertNetworkCheckScheduler,
} from "../queues/jobs";
import { applyRefundCheckOutcome, type LatePromptCheck } from "./worker";

const ATTEMPT_FAILED_SOURCES = paymentIntentLifecycle.sources({
	type: "ATTEMPT_FAILED",
});

const PAYMENT_SUCCEEDED_SOURCES = paymentIntentLifecycle.sources({
	type: "PAYMENT_SUCCEEDED",
});

const isLateSettleableAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
): boolean => attempt.status === "FAILED" || attempt.status === "SUPERSEDED";

const REFUND_FAILED_SOURCES = refundLifecycle.sources({
	type: "REFUND_FAILED",
});

const PAYOUT_FAILED_SOURCES = payoutLifecycle.sources({
	type: "PAYOUT_FAILED",
});

const TERMINAL_REFUND_STATUSES: ReadonlySet<RefundStatus> = new Set([
	RefundStatus.SUCCEEDED,
	RefundStatus.FAILED,
	RefundStatus.CANCELED,
]);

const TERMINAL_PAYOUT_STATUSES: ReadonlySet<PayoutStatus> = new Set([
	PayoutStatus.SUCCEEDED,
	PayoutStatus.FAILED,
	PayoutStatus.CANCELED,
]);

const MAX_CHECK_STEPS = 24;

const heldReceiptIdsSchema = z
	.looseObject({
		held_receipt_ids: z.array(z.string().min(1)).catch([]),
	})
	.catch({ held_receipt_ids: [] });

const rawMatchKeysSchema = z
	.looseObject({
		match_keys: z.array(z.string().min(1)).catch([]),
	})
	.catch({ match_keys: [] });

const isSettledPaymentAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
): boolean =>
	attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE";

const catalogProviderOrUndefined = (provider: string): string | undefined =>
	PROVIDER_CATALOG.some((entry) => entry.adapterId === provider)
		? provider
		: undefined;

const allocateCaptureAcrossReceipts = (
	receipts: readonly Pick<PaymentReceiptRecord, "id" | "amount">[],
	totalMinorAmount: number,
): { receiptId: string; amount: number }[] => {
	if (receipts.length === 0 || totalMinorAmount <= 0) return [];
	const allocations: { receiptId: string; amount: number }[] = [];
	let remaining = totalMinorAmount;
	for (const receipt of receipts) {
		if (remaining <= 0) break;
		const share = Math.min(Number(receipt.amount), remaining);
		if (share <= 0) continue;
		allocations.push({ receiptId: receipt.id, amount: share });
		remaining -= share;
	}
	if (remaining > 0 && allocations.length > 0) {
		allocations[allocations.length - 1]!.amount += remaining;
	}
	return allocations;
};

const creditHeldReceiptToCustomerBalance = async (
	deps: Pick<
		NeutralJobDependencies,
		"context" | "adapter" | "internalAdapter" | "apiVersion"
	>,
	input: {
		receipt: PaymentReceiptRecord;
		intent: PaymentIntentResponse;
		attempt: PaymentAttemptRecord;
		currentTime: Date;
		requestId: string;
	},
): Promise<{
	paymentIntent: PaymentIntentResponse;
	events: readonly EventResponse[];
} | null> => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const { receipt, intent, attempt, currentTime, requestId } = input;
	if (receipt.amount <= 0) return null;
	return runWithTransaction(
		adapter,
		async () => {
			const ops = getAdapterOperations(adapter);
			const rawReceiptId = stripPrefix(receipt.id);
			const [lockedRow] = await ops.findMany(
				"payment_receipts",
				[{ field: "id", value: rawReceiptId }],
				{ limit: 1, lock: "update" },
			);
			if (
				!lockedRow ||
				lockedRow.status !== "HELD" ||
				lockedRow.payment_intent_id !== null
			) {
				return null;
			}
			const lockedAmount = Number(lockedRow.amount);
			if (lockedAmount <= 0) return null;
			await lockCustomer(adapter, intent.customer_id);
			const publicReceiptId = addPrefix("payment_receipts", lockedRow.id);
			const created = await internalAdapter.createPaymentIntent(
				{
					amount: lockedAmount,
					currency: intent.currency,
					phone_number:
						phoneNumberOfPayer(lockedRow) ??
						lockedRow.normalized_payer_phone_number ??
						undefined,
					customer_id: intent.customer_id,
					provider: catalogProviderOrUndefined(lockedRow.provider),
					description: `Held part payment ${lockedRow.provider_transaction_id} kept as customer balance for expired payment intent ${intent.id}`,
					metadata: {
						kind: BALANCE_FUNDING_INTENT_KIND,
						expired_payment_intent_id: intent.id,
						expired_attempt_id: attempt.id,
						payment_receipt_id: publicReceiptId,
					},
				},
				{ receivedPayment: true },
			);
			const transitioned =
				await internalAdapter.updatePaymentIntentStatusIfCurrent(
					created.id,
					BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: currentTime,
					},
				);
			if (!transitioned) {
				throw new Error(
					`Held-receipt balance-funding intent ${created.id} left REQUIRES_CONFIRMATION before succeeding`,
				);
			}
			const assetAmountRaw = String(lockedRow.asset_amount ?? "");
			const fundingAttempt = await settleUnsolicitedAttempt(
				{ adapter, internalAdapter, paymentRegistry: context.paymentRegistry },
				transitioned,
				lockedRow.provider_transaction_id,
				publicReceiptId,
				{
					provider: lockedRow.provider,
					account: lockedRow.receiver_account_id,
					paid: {
						network: lockedRow.network,
						id: lockedRow.asset_id,
						symbol: attempt.asset_symbol,
						decimals: attempt.asset_decimals,
						unit: attempt.asset_unit,
						amount: /^\d+$/.test(assetAmountRaw)
							? BigInt(assetAmountRaw)
							: undefined,
					},
					providerMetadata: {
						provider_receipt_number: lockedRow.provider_transaction_id,
						payment_receipt_id: publicReceiptId,
					},
				},
			);
			const paymentIntent =
				(await internalAdapter.findPaymentIntentById(created.id)) ??
				transitioned;
			const transaction = await internalAdapter.createTransaction({
				customer_id: paymentIntent.customer_id,
				payment_intent_id: paymentIntent.id,
				amount: paymentIntent.amount,
				currency: paymentIntent.currency,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: lockedRow.provider,
				provider_reference: lockedRow.provider_transaction_id,
				description: `Held part payment ${lockedRow.provider_transaction_id} for expired payment intent ${intent.id}`,
			});
			const transactionEvent = await internalAdapter.createEvent({
				type: EventsEnum.TRANSACTION_CREATED,
				data: { transaction },
				object_type: "transaction",
				object_id: transaction.id,
				api_version: apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.TRANSACTION_CREATED,
					`${lockedRow.provider}:${lockedRow.provider_transaction_id}`,
				),
			});
			const step = providerAmountStep(
				context.paymentRegistry?.router(),
				lockedRow.provider,
				paymentIntent.currency,
			);
			const clearingAmount = quantizeToAmountStep(paymentIntent.amount, step);
			const occurredAt =
				lockedRow.occurred_at instanceof Date
					? lockedRow.occurred_at
					: currentTime;
			const credit = await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId: paymentIntent.customer_id,
					type: "PAYMENT_RECEIPT",
					amount: paymentIntent.amount,
					currency: paymentIntent.currency,
					paymentReceiptId: publicReceiptId,
					paymentIntentId: paymentIntent.id,
					transactionId: transaction.id,
					fundedByProvider: ledgerNetwork(lockedRow.provider),
					settlementStep: step,
					effectiveAt: occurredAt,
					postedAt: currentTime,
					description: `Held part payment ${lockedRow.provider_transaction_id} kept as customer balance`,
				},
				{ apiVersion, requestId },
			);
			await internalAdapter.updatePaymentReceipt(lockedRow.id, {
				payment_intent_id: paymentIntent.id,
				transaction_record_id: transaction.id,
				settled_at: currentTime,
				settled_amount: clearingAmount,
				status: "SETTLED",
			});
			await recordReceiptAllocation(adapter, {
				receiptId: lockedRow.id,
				paymentIntentId: paymentIntent.id,
				attemptId: fundingAttempt?.id ?? null,
				amount: clearingAmount,
				currency: paymentIntent.currency,
				settledAt: currentTime,
			});
			const intentCreatedEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_CREATED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_CREATED,
					paymentIntent.id,
				),
			});
			const intentSucceededEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_SUCCEEDED,
					paymentIntent.id,
				),
			});
			await internalAdapter.createAuditLog({
				action: AuditAction.CREATE,
				actor_type: AuditActor.SYSTEM,
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				changes: { after: paymentIntent },
				api_version: apiVersion,
				metadata: { request_id: requestId, expired_attempt_id: attempt.id },
			});
			const events: EventResponse[] = [
				intentCreatedEvent,
				intentSucceededEvent,
				transactionEvent,
			];
			if (credit.event) events.push(credit.event);
			return { paymentIntent, events };
		},
		{ requireTransaction: true },
	);
};

export type DelayableJob = Pick<
	Job,
	"queueName" | "id" | "name" | "moveToDelayed"
> & {
	updateData?: (data: PaymentJobData) => Promise<void>;
};

export interface NeutralJobDependencies {
	context: PaymentContext;
	adapter: DBAdapter;
	internalAdapter: InternalAdapter;
	queues?: InternalQueues;
	redis?: RedisClient | null;
	apiVersion: ApiVersion;
	job?: DelayableJob;
	token?: string;
	signal?: AbortSignal;
	sendTimeoutMs?: number;
	adapterFor?: (
		provider: string,
		testClockId: string | null,
	) => Promise<PaymentProviderAdapter | null>;
	checkLatePrompt?: (
		attempt: PaymentAttemptRecord,
		step: number,
	) => Promise<LatePromptCheck | null>;
	verifyReceiptCallback?: (
		input: {
			attempt: number;
			callback: NonNullable<ReceiptVerifyJobData["callback"]>;
		},
		scheduleNext?: (
			nextData: ReceiptVerifyJobData,
			delayMs: number,
		) => Promise<void>,
	) => Promise<string>;
}

export type OnceSignalOutcome<T> =
	| { ok: true; value: T }
	| { ok: false; aborted: boolean; timedOut: boolean; error: unknown };

export const invokeOnceWithSignal = async <T>(
	timeoutMs: number,
	run: (signal: AbortSignal) => Promise<T>,
	externalSignal?: AbortSignal,
): Promise<OnceSignalOutcome<T>> => {
	const deadline = new AbortController();
	const timer = setTimeout(
		() => deadline.abort(new Error(`Timed out after ${timeoutMs}ms`)),
		timeoutMs,
	);
	const signal = externalSignal
		? AbortSignal.any([deadline.signal, externalSignal])
		: deadline.signal;
	const { promise, resolve, reject } = Promise.withResolvers<T>();
	const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
	if (signal.aborted) {
		onAbort();
	} else {
		signal.addEventListener("abort", onAbort, { once: true });
		try {
			run(signal).then(resolve, reject);
		} catch (error) {
			reject(error);
		}
	}
	try {
		const value = await promise;
		return { ok: true, value };
	} catch (error) {
		return {
			ok: false,
			aborted: signal.aborted,
			timedOut: deadline.signal.aborted,
			error,
		};
	} finally {
		signal.removeEventListener("abort", onAbort);
		clearTimeout(timer);
	}
};

const onTestClock = () => currentClock().testClockId !== null;

export const delayUnresolvableNetwork = async (
	job: DelayableJob | undefined,
	token: string | undefined,
	network: string,
	context?: Pick<PaymentContext, "logger">,
): Promise<never> => {
	const message = `Cannot resolve payment network "${network}"; delaying job by ${UNRESOLVABLE_NETWORK_DELAY_MS}ms`;
	if (job) {
		createWorkerLog({
			queue: {
				queueName: job.queueName,
				jobId: job.id ? String(job.id) : null,
				workerName: `${job.queueName}-worker`,
			},
			outcome: "failed",
		}).error(new Error(message), {
			details: { network, delay_ms: UNRESOLVABLE_NETWORK_DELAY_MS },
		});
		if (!onTestClock()) {
			await job.moveToDelayed(
				realClock.now().getTime() + UNRESOLVABLE_NETWORK_DELAY_MS,
				token,
			);
		}
		throw delayedError();
	}
	context?.logger.error(new Error(message), {
		details: { network, delay_ms: UNRESOLVABLE_NETWORK_DELAY_MS },
	});
	throw delayedError();
};

const rescheduleActiveOrEnqueue = async (
	deps: Pick<NeutralJobDependencies, "job" | "token" | "queues">,
	expectedJobId: string,
	nextJobData: PaymentJobData,
	delayMs: number,
	enqueueExternal: (queues: InternalQueues, delay: number) => Promise<void>,
): Promise<"delayed" | "enqueued" | "skipped"> => {
	if (onTestClock()) return "skipped";
	const safeDelay = Math.max(0, Math.trunc(delayMs));
	if (deps.job && deps.job.id && String(deps.job.id) === expectedJobId) {
		if (deps.job.updateData) {
			await deps.job.updateData(nextJobData);
		}
		await deps.job.moveToDelayed(
			realClock.now().getTime() + safeDelay,
			deps.token,
		);
		throw delayedError();
	}
	if (deps.queues) {
		await enqueueExternal(deps.queues, safeDelay);
		return "enqueued";
	}
	return "skipped";
};

const runWithOptionalRowClock = async <T>(
	internalAdapter: InternalAdapter,
	testClockId: string | null | undefined,
	fn: () => Promise<T>,
): Promise<T> => {
	if (!testClockId) return fn();
	return runWithClock(await resolveRowClock(internalAdapter, testClockId), fn);
};

const ownerFromAdapter = (
	adapter: PaymentProviderAdapter,
	preferredNetwork?: string | null,
): NetworkOwner | null => {
	const networks = adapter.describe().networks;
	const network = preferredNetwork
		? (networks.find((candidate) => candidate.id === preferredNetwork) ??
			networks[0])
		: networks[0];
	return network ? { adapter, network } : null;
};

const resolveNetworkOrDelay = async (
	deps: Pick<
		NeutralJobDependencies,
		"context" | "job" | "token" | "adapterFor"
	>,
	network: string | null | undefined,
	provider?: string | null,
	testClockId?: string | null,
): Promise<NetworkOwner> => {
	if (testClockId && provider && deps.adapterFor) {
		const clockAdapter = await deps.adapterFor(provider, testClockId);
		if (clockAdapter) {
			const owner = ownerFromAdapter(clockAdapter, network);
			if (owner) return owner;
		}
	}
	if (network) {
		const owner = deps.context.paymentRegistry.router().byNetwork(network);
		if (owner) return owner;
	}
	if (
		provider &&
		testClockId &&
		deps.context.paymentRegistry.has(provider, testClockId)
	) {
		const adapter = deps.context.paymentRegistry.adapter(provider, testClockId);
		const owner = ownerFromAdapter(adapter, network);
		if (owner) return owner;
	}
	return delayUnresolvableNetwork(
		deps.job,
		deps.token,
		network ?? "unknown",
		deps.context,
	);
};

const resolveProviderNetwork = async (
	deps: Pick<NeutralJobDependencies, "context" | "adapterFor">,
	provider: string,
	preferredNetwork?: string | null,
	testClockId?: string | null,
): Promise<NetworkOwner | null> => {
	if (testClockId && deps.adapterFor) {
		const clockAdapter = await deps.adapterFor(provider, testClockId);
		if (clockAdapter) {
			const owner = ownerFromAdapter(clockAdapter, preferredNetwork);
			if (owner) return owner;
		}
	}
	const router = deps.context.paymentRegistry.router();
	if (preferredNetwork) {
		const byNet = router.byNetwork(preferredNetwork);
		if (byNet) return byNet;
	}
	if (!deps.context.paymentRegistry.has(provider, testClockId ?? null)) {
		return null;
	}
	const adapter = deps.context.paymentRegistry.adapter(
		provider,
		testClockId ?? null,
	);
	return ownerFromAdapter(adapter, preferredNetwork);
};

const loadStoredFacts = async (
	internalAdapter: InternalAdapter,
	where: Parameters<InternalAdapter["listProviderCallbackFacts"]>[0],
): Promise<StoredFacts[]> => {
	if (!internalAdapter.listProviderCallbackFacts) return [];
	return internalAdapter.listProviderCallbackFacts(where);
};

export const failAttemptAndIntent = async (
	deps: Pick<
		NeutralJobDependencies,
		"context" | "adapter" | "internalAdapter" | "apiVersion"
	>,
	attempt: PaymentAttemptRecord,
	paymentError: ReturnType<typeof paymentErrorForOwner>,
	requestId: string,
	options: { expiresBy?: Date; invoiceFailure?: "record" | "defer" } = {},
): Promise<{ heldUntil: Date | null }> => {
	const { expiresBy, invoiceFailure: invoiceFailureMode = "record" } = options;
	const existingIntent = deps.internalAdapter.findPaymentIntentById
		? await deps.internalAdapter.findPaymentIntentById(
				attempt.payment_intent_id,
			)
		: null;
	const failed = await atomicStateChange(deps.adapter, deps.internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			if (
				existingIntent?.invoice_id &&
				deps.internalAdapter.lockInvoiceWithOwners
			) {
				await deps.internalAdapter.lockInvoiceWithOwners(
					existingIntent.invoice_id,
				);
			}
			await deps.internalAdapter.lockPaymentIntent(attempt.payment_intent_id);
			const attempts = await deps.internalAdapter.lockPaymentAttemptsForIntent(
				attempt.payment_intent_id,
			);
			const live = attempts.find((row) => row.id === attempt.id);
			if (!live || !isLivePaymentAttempt(live)) {
				return { paymentIntent: null, invoiceFailure: null, heldUntil: null };
			}
			const holdUntil = attemptHoldUntil(live);
			if (
				expiresBy !== undefined &&
				holdUntil !== null &&
				holdUntil.getTime() > expiresBy.getTime()
			) {
				return {
					paymentIntent: null,
					invoiceFailure: null,
					heldUntil: holdUntil,
				};
			}
			const failedAttempt = await movePaymentAttempt(
				{ adapter: deps.adapter, internalAdapter: deps.internalAdapter },
				live,
				{ type: "FAIL" },
				{ last_error: paymentError, next_check_at: null },
			);
			const paymentIntent =
				await deps.internalAdapter.updatePaymentIntentStatusIfCurrent(
					attempt.payment_intent_id,
					ATTEMPT_FAILED_SOURCES,
					{ status: PaymentIntentStatus.REQUIRES_CONFIRMATION },
				);
			const refreshed =
				paymentIntent && deps.internalAdapter.findPaymentIntentById
					? ((await deps.internalAdapter.findPaymentIntentById(
							attempt.payment_intent_id,
						)) ?? paymentIntent)
					: paymentIntent;
			const deferInvoiceFailure =
				invoiceFailureMode === "defer" && Boolean(refreshed?.invoice_id);
			if (deferInvoiceFailure) {
				await deps.internalAdapter.updatePaymentAttemptStatusIfCurrent(
					failedAttempt.id,
					[failedAttempt.status],
					{
						status: failedAttempt.status,
						raw: {
							...rawPayloadSchema.parse(failedAttempt.raw),
							pending_invoice_failure: paymentError.code,
						},
					},
				);
			}
			const invoiceFailure =
				!deferInvoiceFailure &&
				refreshed?.invoice_id &&
				Boolean(deps.internalAdapter.findInvoiceById) &&
				deps.context?.dunning
					? await recordInvoicePaymentFailure(deps.internalAdapter, refreshed, {
							apiVersion: deps.apiVersion,
							requestId,
							attemptId: live.id,
							error: {
								code: paymentError.code,
								message: paymentError.message,
							},
							dunning: dunningPolicyOf(deps.context),
						})
					: null;
			return { paymentIntent: refreshed, invoiceFailure, heldUntil: null };
		},
		event: ({ paymentIntent }) =>
			paymentIntent
				? {
						type: EventsEnum.PAYMENT_INTENT_FAILED,
						data: { payment_intent: paymentIntent, error: paymentError },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: deps.apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_FAILED,
							`${paymentIntent.id}:${attempt.id}`,
						),
					}
				: null,
	});
	if (failed.result.invoiceFailure) {
		await runInvoicePaymentFailureEffects(
			deps.context,
			failed.result.invoiceFailure,
		);
	}
	return { heldUntil: failed.result.heldUntil };
};

const pendingInvoiceFailureSchema = z
	.looseObject({
		pending_invoice_failure: z.string().min(1).nullable().catch(null),
	})
	.catch({ pending_invoice_failure: null });

const applyBalanceThenRecordInvoiceFailure = async (
	deps: Pick<
		NeutralJobDependencies,
		"context" | "adapter" | "internalAdapter" | "apiVersion"
	>,
	input: {
		attemptId: string;
		paymentIntentId: string;
		invoiceId: string;
		currentTime: Date;
	},
) => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const requestId = `attempt-expire:${input.attemptId}`;
	const { application, applyFailure, invoiceFailure } =
		await runWithTransaction(
			adapter,
			async () => {
				await internalAdapter.lockInvoiceWithOwners(input.invoiceId);
				await internalAdapter.lockPaymentIntent(input.paymentIntentId);
				const attempts = await internalAdapter.lockPaymentAttemptsForIntent(
					input.paymentIntentId,
				);
				let application: CustomerBalanceApplication | null = null;
				let applyFailure: { error: unknown } | null = null;
				try {
					application = await runInSavepoint(() =>
						applyBalanceToInvoice(
							internalAdapter,
							adapter,
							{ invoiceId: input.invoiceId, onPaymentInProgress: "skip" },
							{ apiVersion, requestId },
						),
					);
				} catch (error) {
					if (!(error instanceof ApiError)) throw error;
					applyFailure = { error };
				}
				const attempt = attempts.find((row) => row.id === input.attemptId);
				const attemptRaw = rawPayloadSchema.parse(attempt?.raw);
				const pendingCode =
					attempt?.status === "FAILED"
						? pendingInvoiceFailureSchema.parse(attemptRaw)
								.pending_invoice_failure
						: null;
				if (!attempt || pendingCode === null) {
					return { application, applyFailure, invoiceFailure: null };
				}
				await internalAdapter.updatePaymentAttemptStatusIfCurrent(
					attempt.id,
					[attempt.status],
					{
						status: attempt.status,
						raw: { ...attemptRaw, pending_invoice_failure: null },
					},
				);
				if (attempts.some(isLivePaymentAttempt) || !context.dunning) {
					return { application, applyFailure, invoiceFailure: null };
				}
				const paymentIntent = await internalAdapter.findPaymentIntentById(
					input.paymentIntentId,
				);
				const paymentError = paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: attempt.provider },
					pendingCode,
					input.currentTime,
				);
				return {
					application,
					applyFailure,
					invoiceFailure: paymentIntent
						? await recordInvoicePaymentFailure(
								internalAdapter,
								paymentIntent,
								{
									apiVersion,
									requestId,
									attemptId: attempt.id,
									error: {
										code: paymentError.code,
										message: paymentError.message,
									},
									dunning: dunningPolicyOf(context),
								},
							)
						: null,
				};
			},
			{ requireTransaction: true },
		);
	if (
		application &&
		application.applied > 0 &&
		context.version &&
		context.options
	) {
		await runCustomerBalanceEffects(context, {
			events: application.events,
			applications: [application],
		});
	}
	await runInvoicePaymentFailureEffects(context, invoiceFailure);
	if (applyFailure) throw applyFailure.error;
};

const loseDroppedX402Delivery = (
	deps: Pick<NeutralJobDependencies, "adapter" | "internalAdapter">,
	attemptId: string,
	paymentIntentId: string,
) =>
	runWithTransaction(
		deps.adapter,
		async () => {
			await deps.internalAdapter.lockPaymentIntent(paymentIntentId);
			const attempt = await deps.internalAdapter.findPaymentAttempt(attemptId);
			if (attempt?.status !== "FAILED") return null;
			const payment =
				await deps.internalAdapter.findX402PaymentByAttempt(attemptId);
			if (payment?.status !== "DELIVERED") return null;
			return deps.internalAdapter.moveX402Payment(payment.id, {
				type: "LOSE",
			});
		},
		{ requireTransaction: true },
	);

export const voidLapsedX402Payment = async (
	deps: NeutralJobDependencies,
	adapter: PaymentProviderAdapter,
	attempt: PaymentAttemptRecord,
): Promise<"voided" | "kept" | "used_unreceipted" | "unavailable"> => {
	const payment = await deps.internalAdapter.findX402PaymentByAttempt(
		attempt.id,
	);
	const port = adapter.authorization;
	const realNow = realClock.now().getTime();
	if (
		payment === null ||
		port === undefined ||
		(payment.claimed_until !== null &&
			payment.claimed_until.getTime() > realNow) ||
		!x402PaymentLifecycle.can(payment.status, { type: "VOID" }) ||
		isRemovedX402Payer(payment.payer) ||
		payment.created_at.getTime() + X402_MAX_VALIDITY_MS > realNow
	) {
		return "kept";
	}
	const authorization = {
		assetId: payment.asset_id,
		payer: payment.payer,
		nonce: payment.nonce,
	};
	const [seen] = await getAdapterOperations(deps.adapter).findMany(
		"payment_receipts",
		[
			{ field: "provider", value: attempt.provider },
			{
				field: "payment_reference",
				value: authorizationMatchKey(authorization),
			},
			{ field: "status", value: ["IGNORED", "DROPPED"], operator: "not_in" },
		],
		{ limit: 1 },
	);
	if (seen !== undefined) return "kept";
	let used: boolean;
	try {
		used = await port.used(
			{ network: payment.network, ...authorization },
			AbortSignal.timeout(X402_CHECK_TIMEOUT_MS),
		);
	} catch (error) {
		deps.context.logger.warn("x402 authorization state could not be read", {
			domain: "payment",
			action: "x402.authorization_state_unavailable",
			outcome: "failed",
			details: {
				x402_payment_id: payment.id,
				network: payment.network,
				error: error instanceof Error ? error.name : "unknown",
			},
		});
		return "unavailable";
	}
	if (used) {
		deps.context.logger.warn(
			"x402 authorization was used on chain but Senly holds no receipt for its transfer",
			{
				domain: "payment",
				action: "x402.authorization_used_without_receipt",
				outcome: "degraded",
				details: {
					x402_payment_id: payment.id,
					payment_intent_id: payment.payment_intent_id,
					network: payment.network,
					facilitator_transaction: payment.facilitator_transaction,
				},
			},
		);
		return "used_unreceipted";
	}
	const voided = await voidX402Payment(
		{
			...deps.context,
			adapter: deps.adapter,
			internalAdapter: deps.internalAdapter,
		},
		payment,
		payment.claimed_until,
		{},
	);
	return voided === null ? "kept" : "voided";
};

const attemptHoldUntil = (attempt: PaymentAttemptRecord): Date | null =>
	attempt.watch_until !== null &&
	attempt.expires_at !== null &&
	attempt.watch_until.getTime() > attempt.expires_at.getTime()
		? attempt.watch_until
		: (attempt.watch_until ?? attempt.expires_at);

const assetForNetwork = (
	network: ProviderNetwork,
	assetId: string,
): ProviderAsset | null =>
	network.assets.find((asset) => asset.id === assetId) ??
	network.assets[0] ??
	null;

const rawPayloadSchema = z.looseObject({}).catch({});

const rawTransactionSchema = z
	.looseObject({
		transaction: z.string().optional().catch(undefined),
	})
	.catch({});

const extractTransactionId = (raw: unknown): string | null => {
	const value = rawTransactionSchema.parse(raw).transaction?.trim();
	return value ? value : null;
};

const settledAttemptRaw = (
	existing: PaymentAttemptRecord["raw"],
	input: { receipt?: string | null; transaction?: string | null },
) => {
	const next = { ...rawPayloadSchema.parse(existing) };
	const receiptRef = input.receipt?.trim() || null;
	const txRef = input.transaction?.trim() || null;
	if (receiptRef) {
		next.provider_receipt_number = receiptRef;
		next.receipt = receiptRef;
	}
	if (txRef) {
		next.transaction = txRef;
	}
	return next;
};

const compactTimestamp = (date: Date): string =>
	date
		.toISOString()
		.replace(/[-:T.Z]/g, "")
		.slice(0, 14);

const receiptPayerFields = (
	network: ProviderNetwork,
	payer: string | null | undefined,
) => {
	const value = payer?.trim() || null;
	if (network.payer.type === "phone") {
		return {
			payer_phone_number: value ?? "",
			normalized_payer_phone_number: value ?? undefined,
			payer_type: value ? "phone" : null,
			payer_identifier: value,
		};
	}
	return {
		payer_phone_number: "",
		normalized_payer_phone_number: undefined,
		payer_type: value ? network.payer.type : null,
		payer_identifier: value,
	};
};

const settleAttemptSuccess = async (
	deps: NeutralJobDependencies,
	attempt: PaymentAttemptRecord,
	owner: NetworkOwner,
	input: {
		receiptCode: string | null;
		transaction?: string | null;
		amountBaseUnits: bigint;
		payer: string | null;
		currentTime: Date;
		requestId: string;
	},
): Promise<{ settled: boolean; receiptId: string | null }> => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const asset = assetForNetwork(owner.network, attempt.asset_id);
	const currency = networkCurrency(owner.network);
	const minorAmount = asset
		? fromBaseUnits(input.amountBaseUnits, asset).value.amount
		: attempt.amount;

	let receiptId: string | null = attempt.receipt_id;
	let duplicateReceipt: PaymentReceiptRecord | null = null;
	let retrySucceededIntent: PaymentIntentResponse | null = null;
	const change = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await internalAdapter.lockPaymentIntent(attempt.payment_intent_id);
			const attempts = await internalAdapter.lockPaymentAttemptsForIntent(
				attempt.payment_intent_id,
			);
			const target = attempts.find((row) => row.id === attempt.id);
			const existingIntent = internalAdapter.findPaymentIntentById
				? await internalAdapter.findPaymentIntentById(attempt.payment_intent_id)
				: null;
			if (
				!target ||
				(!isLivePaymentAttempt(target) && !isLateSettleableAttempt(target))
			) {
				if (existingIntent?.status === PaymentIntentStatus.SUCCEEDED) {
					retrySucceededIntent = existingIntent;
				}
				return null;
			}

			if (existingIntent?.status === PaymentIntentStatus.SUCCEEDED) {
				if (input.receiptCode) {
					const existingReceipt =
						await internalAdapter.findPaymentReceiptByProviderTransactionId(
							attempt.provider,
							input.receiptCode,
						);
					if (existingReceipt) {
						receiptId = existingReceipt.id;
						if (
							existingReceipt.payment_intent_id !== null &&
							stripPrefix(existingReceipt.payment_intent_id) ===
								stripPrefix(existingIntent.id)
						) {
							retrySucceededIntent = existingIntent;
							return null;
						}
						duplicateReceipt = existingReceipt;
					} else if (currency !== null) {
						const created = await internalAdapter.createPaymentReceipt({
							provider: attempt.provider,
							network: attempt.network,
							asset_id: attempt.asset_id,
							asset_amount: input.amountBaseUnits.toString(),
							provider_transaction_id: input.receiptCode,
							payment_reference: attempt.reference ?? attempt.payment_intent_id,
							amount: minorAmount,
							currency,
							provider_transaction_time: compactTimestamp(input.currentTime),
							provider_recorded_at: Math.floor(
								input.currentTime.getTime() / 1000,
							),
							receiver_account_id: attempt.account,
							...receiptPayerFields(
								owner.network,
								input.payer ?? attempt.payer_identifier,
							),
							payer_is_masked: false,
							raw_payload: input.transaction
								? { transaction: input.transaction }
								: {},
						});
						receiptId = created.id;
						duplicateReceipt = created;
					}
				}
				if (isLivePaymentAttempt(target)) {
					const superseded = await movePaymentAttempt(
						{ adapter, internalAdapter },
						target,
						{ type: "SUPERSEDE" },
						{ checked_at: input.currentTime, next_check_at: null },
					);
					if (!duplicateReceipt) {
						await movePaymentAttempt(
							{ adapter, internalAdapter },
							superseded,
							{ type: "SETTLE_LATE" },
							{
								checked_at: input.currentTime,
								next_check_at: null,
								raw: settledAttemptRaw(superseded.raw, {
									receipt: input.receiptCode,
									transaction: input.transaction,
								}),
							},
						);
					}
				} else if (!duplicateReceipt) {
					await movePaymentAttempt(
						{ adapter, internalAdapter },
						target,
						{ type: "SETTLE_LATE" },
						{
							checked_at: input.currentTime,
							next_check_at: null,
							raw: settledAttemptRaw(target.raw, {
								receipt: input.receiptCode,
								transaction: input.transaction,
							}),
						},
					);
				}
				return null;
			}

			if (input.receiptCode) {
				const existingReceipt =
					await internalAdapter.findPaymentReceiptByProviderTransactionId(
						attempt.provider,
						input.receiptCode,
					);
				if (existingReceipt) {
					receiptId = existingReceipt.id;
					if (existingReceipt.payment_intent_id === null) {
						await internalAdapter.updatePaymentReceipt(existingReceipt.id, {
							payment_intent_id: attempt.payment_intent_id,
							settled_at: input.currentTime,
						});
					}
				} else if (currency !== null) {
					const created = await internalAdapter.createPaymentReceipt({
						provider: attempt.provider,
						network: attempt.network,
						asset_id: attempt.asset_id,
						asset_amount: input.amountBaseUnits.toString(),
						provider_transaction_id: input.receiptCode,
						payment_reference: attempt.reference ?? attempt.payment_intent_id,
						amount: minorAmount,
						currency,
						provider_transaction_time: compactTimestamp(input.currentTime),
						provider_recorded_at: Math.floor(
							input.currentTime.getTime() / 1000,
						),
						receiver_account_id: attempt.account,
						...receiptPayerFields(
							owner.network,
							input.payer ?? attempt.payer_identifier,
						),
						payer_is_masked: false,
						payment_intent_id: attempt.payment_intent_id,
						raw_payload: input.transaction
							? { transaction: input.transaction }
							: {},
					});
					receiptId = created.id;
				}
			}

			await movePaymentAttempt(
				{ adapter, internalAdapter },
				target,
				isLivePaymentAttempt(target)
					? { type: "SETTLE" }
					: { type: "SETTLE_LATE" },
				{
					checked_at: input.currentTime,
					next_check_at: null,
					receipt_id: receiptId,
					raw: settledAttemptRaw(target.raw, {
						receipt: input.receiptCode,
						transaction: input.transaction,
					}),
				},
			);
			if (internalAdapter.setPaymentIntentLatestAttempt) {
				await internalAdapter.setPaymentIntentLatestAttempt(
					attempt.payment_intent_id,
					target.id,
				);
			}
			for (const other of attempts) {
				if (other.id !== target.id && isLivePaymentAttempt(other)) {
					await movePaymentAttempt({ adapter, internalAdapter }, other, {
						type: "SUPERSEDE",
					});
				}
			}
			return internalAdapter.updatePaymentIntentStatusIfCurrent(
				attempt.payment_intent_id,
				PAYMENT_SUCCEEDED_SOURCES,
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: input.currentTime,
				},
			);
		},
		event: (paymentIntent) =>
			paymentIntent
				? {
						type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						data: { payment_intent: paymentIntent },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: apiVersion,
						request_id: input.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					}
				: null,
	});

	if (duplicateReceipt) {
		const booking = await bookDuplicateSuccess(
			{
				adapter,
				internalAdapter,
				internalQueues: deps.queues ?? context.internalQueues,
				paymentRegistry: context.paymentRegistry,
			},
			{
				paymentIntentId: attempt.payment_intent_id,
				receipt: duplicateReceipt,
				autoRefund: owner.adapter.describe().refunds === "provider",
				checkoutRequestId: attempt.provider_reference,
				attemptId: attempt.id,
			},
			{ apiVersion, requestId: input.requestId },
		);
		if (booking && context.version && context.options) {
			await runDuplicateSuccessEffects(context, booking, attempt.account);
		}
		return { settled: booking !== null, receiptId };
	}

	if (change.result && context.version && context.options) {
		const check = foldSettleChecks([{ source: "query", outcome: "confirmed" }]);
		assertConfirmedSettleCheck(check);
		await settleReceipt(context, {
			check,
			paymentIntent: change.result,
			captured: true,
			requestId: input.requestId,
			receiptId,
			attemptId: attempt.id,
		});
		await settleCheckoutForCheckoutIntent(
			context,
			internalAdapter,
			adapter,
			change.result,
			{
				apiVersion,
				requestId: input.requestId,
				providerAccountId: attempt.account,
				provider: attempt.provider,
				refundMode: owner.adapter.describe().refunds,
			},
		);
		const queues = deps.queues ?? context.internalQueues;
		if (
			owner.network.flow === "PAYER_TRANSFER" &&
			receiptId !== null &&
			queues
		) {
			await scheduleReceiptRecheckJob(
				queues,
				{ receipt_id: receiptId, network: attempt.network },
				RECEIPT_RECHECK_AFTER_MS,
			);
		}
	} else if (retrySucceededIntent && context.version && context.options) {
		await settleCheckoutForCheckoutIntent(
			context,
			internalAdapter,
			adapter,
			retrySucceededIntent,
			{
				apiVersion,
				requestId: input.requestId,
				providerAccountId: attempt.account,
				provider: attempt.provider,
				refundMode: owner.adapter.describe().refunds,
			},
		);
	}

	return { settled: change.result !== null, receiptId };
};

const SETTLEMENT_HELD_REVIEW_REASON = "settlement_held";
const SETTLEMENT_HELD_RELEASE_LIMIT = 500;

const matchAndSettleVerifiedReceipt = async (
	deps: NeutralJobDependencies,
	receipt: PaymentReceiptRecord,
	owner: NetworkOwner,
	currentTime: Date,
	requestId: string,
	transaction?: string | null,
	matchKeys?: readonly string[],
): Promise<{ matched: boolean; paymentIntentId: string | null }> => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	if (
		owner.network.flow === "PAYER_TRANSFER" &&
		receipt.status !== "SETTLED" &&
		!onTestClock() &&
		internalAdapter.findProviderNetworkHealth
	) {
		const health = await internalAdapter.findProviderNetworkHealth(
			receipt.provider,
			receipt.network,
		);
		if (health?.status === "unhealthy" && health.hold_settlement === true) {
			await internalAdapter.reviewPaymentReceipt(
				receipt.id,
				SETTLEMENT_HELD_REVIEW_REASON,
			);
			return { matched: false, paymentIntentId: null };
		}
	}
	const existingRaw = { ...rawPayloadSchema.parse(receipt.raw_payload) };
	delete existingRaw.verification;
	const settledTransaction =
		transaction?.trim() || extractTransactionId(receipt.raw_payload);
	const asset = assetForNetwork(owner.network, receipt.asset_id);

	let targetIntentId: string | null = receipt.payment_intent_id;
	let matchedAttempt: PaymentAttemptRecord | null = null;
	let matchedInvoiceId: string | null = receipt.matched_invoice_id;

	if (!targetIntentId && internalAdapter.findHeldPaymentAttemptMatchKey) {
		const candidateKeys = [
			...new Set(
				[
					...(matchKeys ?? []),
					...rawMatchKeysSchema.parse(receipt.raw_payload).match_keys,
					receipt.payment_reference,
				].filter((key) => key.trim() !== ""),
			),
		];
		for (const key of candidateKeys) {
			const heldKey = await internalAdapter.findHeldPaymentAttemptMatchKey(
				receipt.provider,
				receipt.network,
				key,
			);
			if (!heldKey) continue;
			const candidateAttempt = await internalAdapter.findPaymentAttempt(
				heldKey.attempt_id,
			);
			if (
				candidateAttempt &&
				(!isAuthorizationMatchKey(key) ||
					receipt.asset_amount === candidateAttempt.asset_amount.toString()) &&
				(isLivePaymentAttempt(candidateAttempt) ||
					isLateSettleableAttempt(candidateAttempt) ||
					isSettledPaymentAttempt(candidateAttempt))
			) {
				matchedAttempt = candidateAttempt;
				targetIntentId = candidateAttempt.payment_intent_id;
				break;
			}
		}
	}

	if (!targetIntentId && internalAdapter.findPaymentIntentById) {
		const byRef = await internalAdapter
			.findPaymentIntentById(receipt.payment_reference)
			.catch(() => null);
		if (
			byRef &&
			(PAYMENT_SUCCEEDED_SOURCES.includes(byRef.status) ||
				byRef.status === PaymentIntentStatus.SUCCEEDED)
		) {
			targetIntentId = byRef.id;
		}
	}

	if (
		!targetIntentId &&
		!matchedInvoiceId &&
		internalAdapter.findInvoiceByNumber
	) {
		const invoice = await internalAdapter
			.findInvoiceByNumber(receipt.payment_reference)
			.catch(() => null);
		if (invoice) {
			matchedInvoiceId = invoice.id;
			if (internalAdapter.findPaymentIntentsByInvoice) {
				const intents = await internalAdapter.findPaymentIntentsByInvoice(
					invoice.id,
				);
				const liveIntent = intents.find((candidate) =>
					PAYMENT_SUCCEEDED_SOURCES.includes(candidate.status),
				);
				if (liveIntent) {
					targetIntentId = liveIntent.id;
				}
			}
		}
	}

	if (!targetIntentId) {
		const receiptBaseUnits = /^\d+$/.test(receipt.asset_amount)
			? BigInt(receipt.asset_amount)
			: null;
		const isLowValue =
			receipt.review_reason === "low_value" ||
			(owner.network.flow === "PAYER_TRANSFER" &&
				asset !== null &&
				receiptBaseUnits !== null &&
				receiptBaseUnits < asset.min);
		if (isLowValue) {
			await internalAdapter.updatePaymentReceipt(receipt.id, {
				raw_payload: existingRaw,
				status: "IGNORED",
				review_reason: "low_value",
			});
			return { matched: false, paymentIntentId: null };
		}
		await internalAdapter.updatePaymentReceipt(receipt.id, {
			raw_payload: existingRaw,
			matched_invoice_id: matchedInvoiceId,
		});
		return { matched: false, paymentIntentId: null };
	}

	const bookMatchedDuplicate = async () => {
		const cleanedReceipt = await internalAdapter.updatePaymentReceipt(
			receipt.id,
			{ raw_payload: existingRaw },
		);
		const booking = await bookDuplicateSuccess(
			{
				adapter,
				internalAdapter,
				internalQueues: deps.queues ?? context.internalQueues,
				paymentRegistry: context.paymentRegistry,
			},
			{
				paymentIntentId: targetIntentId,
				receipt: cleanedReceipt,
				autoRefund: owner.adapter.describe().refunds === "provider",
				checkoutRequestId: matchedAttempt?.provider_reference ?? null,
				attemptId: matchedAttempt?.id ?? null,
			},
			{ apiVersion, requestId },
		);
		if (booking && context.version && context.options) {
			await runDuplicateSuccessEffects(
				context,
				booking,
				receipt.receiver_account_id,
			);
		}
		return { matched: true, paymentIntentId: targetIntentId };
	};

	const existingTarget = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(targetIntentId)
		: null;
	if (existingTarget?.status === PaymentIntentStatus.SUCCEEDED) {
		if (
			receipt.payment_intent_id !== null &&
			stripPrefix(receipt.payment_intent_id) === stripPrefix(existingTarget.id)
		) {
			if (context.version && context.options) {
				await settleCheckoutForCheckoutIntent(
					context,
					internalAdapter,
					adapter,
					existingTarget,
					{
						apiVersion,
						requestId,
						providerAccountId: receipt.receiver_account_id,
						provider: receipt.provider,
						refundMode: owner.adapter.describe().refunds,
					},
				);
			}
			return { matched: true, paymentIntentId: targetIntentId };
		}
		return bookMatchedDuplicate();
	}

	let alreadySucceeded = false;
	let invalidIncomingReceipt = false;
	let heldAttempt: PaymentAttemptRecord | null = null;
	let capturedReceipts: Pick<PaymentReceiptRecord, "id" | "amount">[] = [
		receipt,
	];
	let settledAllocations: { receiptId: string; amount: number }[] = [];
	const change = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			await internalAdapter.lockPaymentIntent(targetIntentId);
			const lockedIntent = internalAdapter.findPaymentIntentById
				? await internalAdapter.findPaymentIntentById(targetIntentId)
				: null;
			if (lockedIntent?.status === PaymentIntentStatus.SUCCEEDED) {
				alreadySucceeded = true;
				return null;
			}
			const attempts =
				await internalAdapter.lockPaymentAttemptsForIntent(targetIntentId);
			const targetAttempt =
				(matchedAttempt
					? attempts.find((row) => row.id === matchedAttempt?.id)
					: attempts.find((row) => isLivePaymentAttempt(row))) ?? null;

			if (
				targetAttempt &&
				targetAttempt.flow === "PAYER_TRANSFER" &&
				isLivePaymentAttempt(targetAttempt)
			) {
				const attemptRaw = rawPayloadSchema.parse(targetAttempt.raw);
				const prevHeldIds =
					heldReceiptIdsSchema.parse(attemptRaw).held_receipt_ids;
				if (prevHeldIds.includes(receipt.id)) {
					heldAttempt = targetAttempt;
					return null;
				}
				const incomingBase = /^\d+$/.test(receipt.asset_amount)
					? BigInt(receipt.asset_amount)
					: 0n;
				if (incomingBase <= 0n) {
					invalidIncomingReceipt = true;
					return null;
				}
				const newReceivedBase =
					targetAttempt.asset_amount_received + incomingBase;
				const expectedBase =
					targetAttempt.asset_amount - targetAttempt.asset_offset;
				if (newReceivedBase < expectedBase) {
					const updatedAttempt =
						await internalAdapter.updatePaymentAttemptStatusIfCurrent(
							targetAttempt.id,
							[targetAttempt.status],
							{
								status: targetAttempt.status,
								asset_amount_received: newReceivedBase,
								checked_at: currentTime,
								raw: {
									...attemptRaw,
									held_receipt_ids: [...prevHeldIds, receipt.id],
								},
							},
						);
					await internalAdapter.updatePaymentReceipt(receipt.id, {
						status: "HELD",
						raw_payload: {
							...existingRaw,
							held_for_attempt_id: targetAttempt.id,
							held_for_payment_intent_id: targetIntentId,
						},
					});
					heldAttempt = updatedAttempt ?? targetAttempt;
					return null;
				}

				const heldRows: PaymentReceiptRecord[] = [];
				for (const heldId of prevHeldIds) {
					const heldRow = await internalAdapter.findPaymentReceiptById(heldId);
					if (!heldRow || heldRow.status !== "HELD") continue;
					heldRows.push(heldRow);
				}
				capturedReceipts = [...heldRows, receipt];
				const captureTargetAmount = lockedIntent
					? quantizeToAmountStep(
							lockedIntent.amount,
							providerAmountStep(
								context.paymentRegistry?.router(),
								receipt.provider,
								lockedIntent.currency,
							),
						)
					: capturedReceipts.reduce(
							(sum, item) => sum + Number(item.amount),
							0,
						);
				settledAllocations = allocateCaptureAcrossReceipts(
					capturedReceipts,
					captureTargetAmount,
				);
				const allocationByReceiptId = new Map(
					settledAllocations.map((entry) => [entry.receiptId, entry.amount]),
				);
				for (const heldRow of heldRows) {
					await internalAdapter.updatePaymentReceipt(heldRow.id, {
						payment_intent_id: targetIntentId,
						matched_invoice_id: matchedInvoiceId,
						settled_at: currentTime,
						settled_amount: allocationByReceiptId.get(heldRow.id),
						status: "SETTLED",
					});
				}
				await internalAdapter.updatePaymentReceipt(receipt.id, {
					raw_payload: existingRaw,
					payment_intent_id: targetIntentId,
					matched_invoice_id: matchedInvoiceId,
					settled_at: currentTime,
					settled_amount: allocationByReceiptId.get(receipt.id),
				});
				matchedAttempt = targetAttempt;
				await movePaymentAttempt(
					{ adapter, internalAdapter },
					targetAttempt,
					{ type: "SETTLE" },
					{
						receipt_id: receipt.id,
						asset_amount_received: newReceivedBase,
						checked_at: currentTime,
						next_check_at: null,
						raw: settledAttemptRaw(targetAttempt.raw, {
							receipt: receipt.provider_transaction_id,
							transaction: settledTransaction,
						}),
					},
				);
				if (internalAdapter.setPaymentIntentLatestAttempt) {
					await internalAdapter.setPaymentIntentLatestAttempt(
						targetIntentId,
						targetAttempt.id,
					);
				}
				return internalAdapter.updatePaymentIntentStatusIfCurrent(
					targetIntentId,
					PAYMENT_SUCCEEDED_SOURCES,
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: currentTime,
					},
				);
			}

			const singleSettledAmount = lockedIntent
				? quantizeToAmountStep(
						lockedIntent.amount,
						providerAmountStep(
							context.paymentRegistry?.router(),
							receipt.provider,
							lockedIntent.currency,
						),
					)
				: undefined;
			await internalAdapter.updatePaymentReceipt(receipt.id, {
				raw_payload: existingRaw,
				payment_intent_id: targetIntentId,
				matched_invoice_id: matchedInvoiceId,
				settled_at: currentTime,
				settled_amount: singleSettledAmount,
			});
			if (
				targetAttempt &&
				(isLivePaymentAttempt(targetAttempt) ||
					isLateSettleableAttempt(targetAttempt))
			) {
				matchedAttempt = targetAttempt;
				await movePaymentAttempt(
					{ adapter, internalAdapter },
					targetAttempt,
					isLivePaymentAttempt(targetAttempt)
						? { type: "SETTLE" }
						: { type: "SETTLE_LATE" },
					{
						receipt_id: receipt.id,
						checked_at: currentTime,
						next_check_at: null,
						raw: settledAttemptRaw(targetAttempt.raw, {
							receipt: receipt.provider_transaction_id,
							transaction: settledTransaction,
						}),
					},
				);
				if (internalAdapter.setPaymentIntentLatestAttempt) {
					await internalAdapter.setPaymentIntentLatestAttempt(
						targetIntentId,
						targetAttempt.id,
					);
				}
			}
			return internalAdapter.updatePaymentIntentStatusIfCurrent(
				targetIntentId,
				PAYMENT_SUCCEEDED_SOURCES,
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: currentTime,
				},
			);
		},
		event: (paymentIntent) =>
			paymentIntent
				? {
						type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						data: { payment_intent: paymentIntent },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					}
				: null,
	});

	if (invalidIncomingReceipt) {
		if (internalAdapter.reviewPaymentReceipt) {
			await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
		}
		return { matched: false, paymentIntentId: null };
	}

	if (heldAttempt) {
		const remainderTarget: PaymentAttemptRecord = heldAttempt;
		if (deps.queues) {
			await enqueueAttemptRemainderJob(deps.queues, {
				attempt_id: remainderTarget.id,
				network: remainderTarget.network,
			});
		} else {
			await handleAttemptRemainder(
				{
					attempt_id: remainderTarget.id,
					network: remainderTarget.network,
				},
				deps,
			);
		}
		return { matched: true, paymentIntentId: targetIntentId };
	}

	if (alreadySucceeded) {
		return bookMatchedDuplicate();
	}

	if (change.result && context.version && context.options) {
		const check = foldSettleChecks([
			{ source: "lookup", outcome: "confirmed" },
		]);
		assertConfirmedSettleCheck(check);
		const step = providerAmountStep(
			context.paymentRegistry?.router(),
			receipt.provider,
			change.result.currency,
		);
		const clearingAmount = quantizeToAmountStep(change.result.amount, step);
		const receiptAllocations =
			settledAllocations.length > 0
				? settledAllocations
				: allocateCaptureAcrossReceipts(capturedReceipts, clearingAmount);
		await settleReceipt(context, {
			check,
			paymentIntent: change.result,
			captured: true,
			requestId,
			receiptId: receipt.id,
			attemptId: matchedAttempt?.id ?? null,
			receiptAllocations,
		});
		await settleCheckoutForCheckoutIntent(
			context,
			internalAdapter,
			adapter,
			change.result,
			{
				apiVersion,
				requestId,
				providerAccountId: receipt.receiver_account_id,
				provider: receipt.provider,
				refundMode: owner.adapter.describe().refunds,
			},
		);
		const queues = deps.queues ?? context.internalQueues;
		if (owner.network.flow === "PAYER_TRANSFER" && queues) {
			await scheduleReceiptRecheckJob(
				queues,
				{ receipt_id: receipt.id, network: receipt.network },
				RECEIPT_RECHECK_AFTER_MS,
			);
		}
	}

	return { matched: true, paymentIntentId: targetIntentId };
};

export const handleAttemptSend = async (
	data: AttemptSendJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, adapter, internalAdapter, queues } = deps;
	const existing = await internalAdapter.findPaymentAttempt(data.attempt_id);
	if (!existing) return { status: "missing" as const };
	const intent = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(existing.payment_intent_id)
		: null;
	const testClockId = intent?.test_clock_id ?? null;
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		if (existing.status !== "STARTED" || existing.sent_at !== null) {
			if (
				existing.status === "STARTED" &&
				existing.sent_at !== null &&
				existing.provider_reference === null
			) {
				const owner = await resolveNetworkOrDelay(
					deps,
					data.network ?? existing.network,
					existing.provider,
					testClockId,
				);
				const timing = owner.adapter.describe().timing;
				const delayMs =
					timing.unknownOutcomeFailAfterMs ??
					timing.checksAfterMs[0] ??
					timing.checkEveryMs;
				await movePaymentAttempt(
					{ adapter, internalAdapter },
					existing,
					{ type: "SEND_UNKNOWN" },
					{ next_check_at: new Date(existing.sent_at.getTime() + delayMs) },
				);
				if (queues) {
					await scheduleAttemptCheckJob(
						queues,
						{ attempt_id: existing.id, attempt: 0, network: existing.network },
						delayMs,
					);
				}
				return {
					status: "outcome_unknown" as const,
					attemptId: existing.id,
					aborted: false,
				};
			}
			return {
				status: "already_sent" as const,
				attemptStatus: existing.status,
			};
		}

		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? existing.network,
			existing.provider,
			testClockId,
		);
		const sendFn = owner.adapter.collect?.send;
		if (!sendFn) return { status: "unsupported" as const };

		const timing = owner.adapter.describe().timing;
		const firstCheckMs = timing.checksAfterMs[0] ?? timing.checkEveryMs;
		const sendTime = now();
		const initialNextCheckAt = new Date(sendTime.getTime() + firstCheckMs);
		const claimed = await runWithTransaction(
			adapter,
			async () => {
				await internalAdapter.lockPaymentIntent(existing.payment_intent_id);
				const rows = await internalAdapter.lockPaymentAttemptsForIntent(
					existing.payment_intent_id,
				);
				const current = rows.find((row) => row.id === existing.id);
				if (
					!current ||
					current.status !== "STARTED" ||
					current.sent_at !== null
				) {
					return null;
				}
				return internalAdapter.updatePaymentAttemptStatusIfCurrent(
					current.id,
					["STARTED"],
					{
						status: "STARTED",
						sent_at: sendTime,
						next_check_at: initialNextCheckAt,
					},
				);
			},
			{ requireTransaction: true },
		);
		if (!claimed) {
			return {
				status: "already_sent" as const,
				attemptStatus: existing.status,
			};
		}

		const attemptReference = claimed.reference ?? claimed.id;
		const timeoutMs =
			deps.sendTimeoutMs ?? PROVIDER_CALL_SETTINGS.timeoutMs["collect.send"];
		const outcome = await invokeOnceWithSignal(
			timeoutMs,
			(signal) =>
				sendFn(
					{
						reference: attemptReference,
						idempotencyKey: attemptReference,
						network: claimed.network,
						assetId: claimed.asset_id,
						payer: claimed.payer_identifier ?? "",
						amount: claimed.asset_amount,
						now: sendTime,
					},
					signal,
				),
			deps.signal,
		);

		if (!outcome.ok || outcome.value.kind === "outcome_unknown") {
			const nextCheckAt =
				timing.unknownOutcomeFailAfterMs !== null
					? new Date(sendTime.getTime() + timing.unknownOutcomeFailAfterMs)
					: null;
			await movePaymentAttempt(
				{ adapter, internalAdapter },
				claimed,
				{ type: "SEND_UNKNOWN" },
				{ next_check_at: nextCheckAt },
			);
			if (queues && timing.unknownOutcomeFailAfterMs !== null) {
				await scheduleAttemptCheckJob(
					queues,
					{ attempt_id: claimed.id, attempt: 0, network: claimed.network },
					timing.unknownOutcomeFailAfterMs,
				);
			}
			return {
				status: "outcome_unknown" as const,
				attemptId: claimed.id,
				aborted: !outcome.ok ? outcome.aborted : false,
			};
		}

		if (outcome.value.kind === "not_sent") {
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				claimed.id,
				["STARTED"],
				{ status: "STARTED", sent_at: null, next_check_at: null },
			);
			throw new Error(`Provider did not send attempt ${claimed.id}`);
		}

		if (outcome.value.kind === "refused") {
			const paymentError = providerResultError(
				context,
				{ provider: claimed.provider },
				"collect",
				outcome.value.providerCode,
				now(),
			);
			await failAttemptAndIntent(
				deps,
				claimed,
				paymentError,
				`attempt-send:${claimed.id}`,
			);
			return { status: "refused" as const, attemptId: claimed.id };
		}

		const nextCheckAt = new Date(sendTime.getTime() + firstCheckMs);
		const issuePatch: NonNullable<Parameters<typeof movePaymentAttempt>[3]> = {
			provider_reference: outcome.value.providerReference,
			next_check_at: nextCheckAt,
		};
		if (outcome.value.providerFacts) {
			issuePatch.raw = {
				...(claimed.raw ?? {}),
				...outcome.value.providerFacts,
			};
		}
		const providerReference = outcome.value.providerReference;
		let referenceSaved = true;
		try {
			await movePaymentAttempt(
				{ adapter, internalAdapter },
				claimed,
				{ type: "ISSUE" },
				issuePatch,
			);
		} catch (error) {
			if (!queues || onTestClock()) throw error;
			referenceSaved = false;
			context.logger.error(error instanceof Error ? error : String(error), {
				domain: "payment",
				action: "attempt.reference_unsaved",
				outcome: "failed",
				provider: { provider: claimed.provider },
				details: {
					attempt_id: claimed.id,
					provider_reference: providerReference,
				},
			});
		}
		if (queues) {
			await scheduleAttemptCheckJob(
				queues,
				referenceSaved
					? { attempt_id: claimed.id, attempt: 0, network: claimed.network }
					: {
							attempt_id: claimed.id,
							attempt: 0,
							network: claimed.network,
							provider_reference: providerReference,
						},
				referenceSaved ? firstCheckMs : 0,
			);
			if (claimed.watch_until !== null) {
				await scheduleAttemptExpireJob(
					queues,
					{ attempt_id: claimed.id, network: claimed.network },
					claimed.watch_until,
				);
			}
		}
		return {
			status: referenceSaved
				? ("started" as const)
				: ("reference_unsaved" as const),
			attemptId: claimed.id,
			providerReference,
		};
	});
};

const saveCarriedReference = async (
	deps: Pick<NeutralJobDependencies, "adapter" | "internalAdapter">,
	attempt: PaymentAttemptRecord,
	providerReference: string,
): Promise<PaymentAttemptRecord> => {
	if (attempt.provider_reference !== null) return attempt;
	const change = { provider_reference: providerReference };
	if (attempt.status === "STARTED" || attempt.status === "OUTCOME_UNKNOWN") {
		return movePaymentAttempt(
			deps,
			attempt,
			{ type: attempt.status === "STARTED" ? "ISSUE" : "REFERENCE_FOUND" },
			change,
		);
	}
	return (
		(await deps.internalAdapter.updatePaymentAttemptStatusIfCurrent(
			attempt.id,
			[attempt.status],
			{ ...change, status: attempt.status },
		)) ?? attempt
	);
};

export const handleAttemptCheck = async (
	data: AttemptCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter } = deps;
	const found = await internalAdapter.findPaymentAttempt(data.attempt_id);
	const attempt =
		found && data.provider_reference
			? await saveCarriedReference(deps, found, data.provider_reference)
			: found;
	const isLateCheck =
		attempt !== null &&
		!isLivePaymentAttempt(attempt) &&
		isLateSettleableAttempt(attempt) &&
		attempt.provider_reference !== null;
	if (!attempt || (!isLivePaymentAttempt(attempt) && !isLateCheck)) {
		return {
			status: "closed" as const,
			attemptStatus: attempt?.status ?? null,
		};
	}
	const intent = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(attempt.payment_intent_id)
		: null;
	const testClockId = intent?.test_clock_id ?? null;
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? attempt.network,
			attempt.provider,
			testClockId,
		);
		const timing = owner.adapter.describe().timing;
		const currentTime = now();

		if (
			attempt.status === "OUTCOME_UNKNOWN" &&
			attempt.provider_reference === null
		) {
			if (timing.unknownOutcomeFailAfterMs !== null) {
				const sentAt = attempt.sent_at ?? attempt.created_at;
				const elapsed = currentTime.getTime() - sentAt.getTime();
				if (elapsed >= timing.unknownOutcomeFailAfterMs) {
					const paymentError = paymentErrorForOwner(
						context.paymentRegistry,
						{ provider: attempt.provider },
						"payment_initiation_failed",
						currentTime,
					);
					await failAttemptAndIntent(
						deps,
						attempt,
						paymentError,
						`attempt-check:${attempt.id}`,
					);
					return {
						status: "failed_unknown_outcome" as const,
						attemptId: attempt.id,
					};
				}
				const remainingMs = timing.unknownOutcomeFailAfterMs - elapsed;
				await internalAdapter.updatePaymentAttemptStatusIfCurrent(
					attempt.id,
					["OUTCOME_UNKNOWN"],
					{
						status: "OUTCOME_UNKNOWN",
						checked_at: currentTime,
						next_check_at: new Date(currentTime.getTime() + remainingMs),
					},
				);
				const nextData: AttemptCheckJobData = {
					attempt_id: attempt.id,
					attempt: (data.attempt ?? 0) + 1,
					network: attempt.network,
				};
				await rescheduleActiveOrEnqueue(
					deps,
					attemptCheckJobId(attempt.id),
					{ type: "attempt_check", data: nextData },
					remainingMs,
					async (queues, delay) => {
						await scheduleAttemptCheckJob(queues, nextData, delay);
					},
				);
				return {
					status: "waiting_unknown_outcome" as const,
					attemptId: attempt.id,
					remainingMs,
				};
			}
			return {
				status: "waiting_unknown_outcome" as const,
				attemptId: attempt.id,
			};
		}

		const storedEvents =
			attempt.provider_reference !== null
				? await loadStoredFacts(internalAdapter, {
						payment_intent_id: attempt.payment_intent_id,
						provider_reference: attempt.provider_reference,
					})
				: [];

		if (
			isLateCheck &&
			storedEvents.length === 0 &&
			intent?.status === PaymentIntentStatus.SUCCEEDED &&
			deps.checkLatePrompt
		) {
			const step = data.attempt ?? 0;
			const late = await deps.checkLatePrompt(attempt, step);
			if (late !== null) {
				if (late.outcome === "rechecking") {
					const nextData: AttemptCheckJobData = {
						attempt_id: attempt.id,
						attempt: step + 1,
						network: attempt.network,
					};
					await rescheduleActiveOrEnqueue(
						deps,
						attemptCheckJobId(attempt.id),
						{ type: "attempt_check", data: nextData },
						late.delayMs,
						async (queues, delay) => {
							await scheduleAttemptCheckJob(queues, nextData, delay);
						},
					);
				}
				return { status: late.outcome, attemptId: attempt.id };
			}
		}
		const calls = context.paymentRegistry.callsFor(owner.adapter);
		const result = await calls.query(
			{
				reference: attempt.reference ?? attempt.id,
				network: attempt.network,
				providerReference: attempt.provider_reference,
				events: storedEvents,
				now: currentTime,
			},
			deps.signal,
		);

		if (result.ok && result.value.status === "failed") {
			if (isLateCheck) {
				return {
					status: "closed" as const,
					attemptStatus: attempt.status,
				};
			}
			const paymentError = providerResultError(
				context,
				{ provider: attempt.provider },
				"collect",
				result.value.providerCode,
				currentTime,
			);
			await failAttemptAndIntent(
				deps,
				attempt,
				paymentError,
				`attempt-check:${attempt.id}`,
			);
			return { status: "failed" as const, attemptId: attempt.id };
		}

		if (result.ok && result.value.status === "succeeded") {
			const settled = await settleAttemptSuccess(deps, attempt, owner, {
				receiptCode: result.value.receipt,
				transaction: extractTransactionId(result.value.raw),
				amountBaseUnits: result.value.amount,
				payer: result.value.payer,
				currentTime,
				requestId: `attempt-check:${attempt.id}`,
			});
			return {
				status: "succeeded" as const,
				attemptId: attempt.id,
				settled: settled.settled,
				receiptId: settled.receiptId,
			};
		}

		if (isLateCheck) {
			return {
				status: "closed" as const,
				attemptStatus: attempt.status,
			};
		}

		const step = data.attempt ?? 0;
		const nextDelayMs = timing.checksAfterMs[step + 1] ?? timing.checkEveryMs;
		const nextCheckAt = new Date(currentTime.getTime() + nextDelayMs);
		const withinWatch =
			attempt.watch_until === null ||
			nextCheckAt.getTime() <= attempt.watch_until.getTime();
		await internalAdapter.updatePaymentAttemptStatusIfCurrent(
			attempt.id,
			[attempt.status],
			{
				status: attempt.status,
				checked_at: currentTime,
				next_check_at: withinWatch ? nextCheckAt : null,
			},
		);
		if (withinWatch) {
			const nextData: AttemptCheckJobData = {
				attempt_id: attempt.id,
				attempt: step + 1,
				network: attempt.network,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				attemptCheckJobId(attempt.id),
				{ type: "attempt_check", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await scheduleAttemptCheckJob(queues, nextData, delay);
				},
			);
		} else if (attempt.watch_until !== null) {
			const queues = deps.queues ?? context.internalQueues;
			if (queues) {
				await scheduleAttemptExpireJob(
					queues,
					{ attempt_id: attempt.id, network: attempt.network },
					attempt.watch_until,
				);
			}
		}
		return {
			status: result.ok ? result.value.status : "retry_scheduled",
			attemptId: attempt.id,
			nextDelayMs: withinWatch ? nextDelayMs : null,
		};
	});
};

export const handleAttemptExpire = async (
	data: AttemptExpireJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter, job, token } = deps;
	const attempt = await internalAdapter.findPaymentAttempt(data.attempt_id);
	if (!attempt) return { status: "missing" as const };
	const intent = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(attempt.payment_intent_id)
		: null;
	const testClockId = intent?.test_clock_id ?? null;
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? attempt.network,
			attempt.provider,
			testClockId,
		);
		const currentTime = now();

		if (attempt.flow === "PAYER_TRANSFER" && !onTestClock()) {
			const health = internalAdapter.findProviderNetworkHealth
				? await internalAdapter.findProviderNetworkHealth(
						attempt.provider,
						attempt.network,
					)
				: null;
			if (health?.status === "unhealthy") {
				if (job) {
					await job.moveToDelayed(
						realClock.now().getTime() + NETWORK_CHECK_UNHEALTHY_EVERY_MS,
						token,
					);
					throw delayedError();
				}
				return {
					status: "delayed_for_outage" as const,
					attemptId: attempt.id,
				};
			}
			const holdUntil = attemptHoldUntil(attempt);
			if (holdUntil !== null && currentTime.getTime() < holdUntil.getTime()) {
				if (job) {
					await job.moveToDelayed(holdUntil.getTime(), token);
					throw delayedError();
				}
				return {
					status: "delayed_for_window" as const,
					attemptId: attempt.id,
				};
			}
		}

		if (attempt.flow === "PAYER_TRANSFER" && attempt.watch_until !== null) {
			const stream = owner.adapter.observe
				?.streams()
				.find((candidate) => candidate.network === attempt.network);
			if (stream) {
				const cursor = await internalAdapter.findProviderWatchCursor({
					provider: attempt.provider,
					network: attempt.network,
					account: attempt.account,
					stream: stream.id,
				});
				const cursorObservedMs = cursor ? cursor.updated_at.getTime() : 0;
				const requiredTimeMs =
					attempt.watch_until.getTime() + CURSOR_EXPIRY_LAG_MS;
				if (!cursor || cursorObservedMs <= requiredTimeMs) {
					if (job && !onTestClock()) {
						await job.moveToDelayed(
							realClock.now().getTime() + stream.activeEveryMs,
							token,
						);
						throw delayedError();
					}
					return {
						status: "delayed_for_cursor" as const,
						attemptId: attempt.id,
					};
				}
			}
		}

		const invoiceDecisionPending =
			attempt.status === "FAILED" &&
			pendingInvoiceFailureSchema.parse(rawPayloadSchema.parse(attempt.raw))
				.pending_invoice_failure !== null;
		const relatedReceipts = attempt.reference
			? await internalAdapter.findPaymentReceiptsByReference({
					provider: attempt.provider,
					payment_reference: attempt.reference,
					amount: attempt.amount,
					recorded_from: Math.floor(attempt.created_at.getTime() / 1000) - 60,
					recorded_to: Math.floor(currentTime.getTime() / 1000) + 60,
				})
			: [];
		if (
			!invoiceDecisionPending &&
			relatedReceipts.some((receipt) => receipt.status === "DETECTED")
		) {
			return {
				status: "held_by_detected_receipt" as const,
				attemptId: attempt.id,
			};
		}
		const attemptMatchKeys =
			internalAdapter.listPaymentAttemptMatchKeysForAttempt !== undefined
				? await internalAdapter.listPaymentAttemptMatchKeysForAttempt(
						stripPrefix(attempt.id),
					)
				: [];
		const activeMatchKeyValues = [
			...new Set(
				attemptMatchKeys
					.filter((entry) => entry.active)
					.map((entry) => entry.match_key),
			),
		];
		if (
			!invoiceDecisionPending &&
			activeMatchKeyValues.length > 0 &&
			deps.adapter.findMany !== undefined
		) {
			const detectedByMatchKey = await getAdapterOperations(
				deps.adapter,
			).findMany(
				"payment_receipts",
				[
					{ field: "provider", value: attempt.provider },
					{
						field: "payment_reference",
						value: activeMatchKeyValues,
						operator: "in",
					},
					{ field: "status", value: "DETECTED" },
				],
				{ limit: 1 },
			);
			if (detectedByMatchKey.length > 0) {
				return {
					status: "held_by_detected_receipt" as const,
					attemptId: attempt.id,
				};
			}
		}

		const loadHeldReceipts = async (
			source: PaymentAttemptRecord,
		): Promise<PaymentReceiptRecord[]> => {
			const ids = heldReceiptIdsSchema.parse(
				rawPayloadSchema.parse(source.raw),
			).held_receipt_ids;
			const rows: PaymentReceiptRecord[] = [];
			for (const receiptId of ids) {
				const found = await internalAdapter.findPaymentReceiptById(receiptId);
				if (found && found.status === "HELD") {
					rows.push(found);
				}
			}
			return rows;
		};

		const initialHeldReceipts = await loadHeldReceipts(attempt);
		const quarantineUntil = new Date(
			currentTime.getTime() + matchKeyQuarantineMs(owner.network),
		);
		const isLiveAtStart = isLivePaymentAttempt(attempt);
		if (
			isLiveAtStart &&
			(await voidLapsedX402Payment(deps, owner.adapter, attempt)) ===
				"unavailable"
		) {
			if (job) {
				await job.moveToDelayed(
					realClock.now().getTime() + UNAVAILABLE_CHECK_RETRY_MS,
					token,
				);
				throw delayedError();
			}
			return {
				status: "delayed_for_authorization" as const,
				attemptId: attempt.id,
			};
		}
		if (isLiveAtStart) {
			const hasHeld =
				initialHeldReceipts.length > 0 ||
				relatedReceipts.some((receipt) => receipt.status === "HELD");
			const errorCode = hasHeld ? "transfer_underpaid" : "reservation_expired";
			const paymentError = paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: attempt.provider },
				errorCode,
				currentTime,
			);
			const { heldUntil } = await failAttemptAndIntent(
				deps,
				attempt,
				paymentError,
				`attempt-expire:${attempt.id}`,
				{
					expiresBy:
						attempt.flow === "PAYER_TRANSFER" && !onTestClock()
							? currentTime
							: undefined,
					invoiceFailure: "defer",
				},
			);
			if (heldUntil !== null) {
				if (job) {
					await job.moveToDelayed(heldUntil.getTime(), token);
					throw delayedError();
				}
				return {
					status: "delayed_for_window" as const,
					attemptId: attempt.id,
				};
			}
		}
		if (isLiveAtStart || attempt.status === "FAILED") {
			await loseDroppedX402Delivery(
				deps,
				attempt.id,
				attempt.payment_intent_id,
			);
		}
		let creditFailure: { error: unknown } | null = null;
		if ((isLiveAtStart || attempt.status === "FAILED") && intent?.customer_id) {
			const refreshedAttempt =
				(isLiveAtStart
					? await internalAdapter.findPaymentAttempt(attempt.id)
					: null) ?? attempt;
			const heldReceipts = isLiveAtStart
				? await loadHeldReceipts(refreshedAttempt)
				: initialHeldReceipts;
			try {
				for (const heldReceipt of heldReceipts) {
					const credited = await creditHeldReceiptToCustomerBalance(deps, {
						receipt: heldReceipt,
						intent,
						attempt: refreshedAttempt,
						currentTime,
						requestId: `attempt-expire:${attempt.id}:${heldReceipt.id}`,
					});
					if (credited && context.version && context.options) {
						for (const event of credited.events) {
							await runPostCommitEffects(
								{ context },
								{ event, scope: event.type },
							);
						}
					}
				}
			} catch (error) {
				creditFailure = { error };
			}
		}
		if ((isLiveAtStart || attempt.status === "FAILED") && intent?.invoice_id) {
			await applyBalanceThenRecordInvoiceFailure(deps, {
				attemptId: attempt.id,
				paymentIntentId: attempt.payment_intent_id,
				invoiceId: intent.invoice_id,
				currentTime,
			});
		}
		if (creditFailure) throw creditFailure.error;

		await internalAdapter.releasePaymentAttemptMatchKeys(attempt.id, {
			released_at: currentTime,
			quarantine_until: quarantineUntil,
		});
		return { status: "expired" as const, attemptId: attempt.id };
	});
};

export const handleAttemptRemainder = async (
	data: AttemptRemainderJobData,
	deps: NeutralJobDependencies,
) => {
	const { adapter, internalAdapter } = deps;
	const attempt = await internalAdapter.findPaymentAttempt(data.attempt_id);
	if (!attempt) return { status: "missing" as const };
	const intent = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(attempt.payment_intent_id)
		: null;
	const testClockId = intent?.test_clock_id ?? null;
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		if (!isLivePaymentAttempt(attempt) || attempt.flow !== "PAYER_TRANSFER") {
			return { status: "skipped" as const, attemptId: attempt.id };
		}
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? attempt.network,
			attempt.provider,
			testClockId,
		);
		const asset = assetForNetwork(owner.network, attempt.asset_id);
		if (!asset) {
			return { status: "skipped" as const, attemptId: attempt.id };
		}
		if (
			!internalAdapter.lockPaymentReservationGroup ||
			!internalAdapter.createPaymentAttemptMatchKey
		) {
			return { status: "skipped" as const, attemptId: attempt.id };
		}
		const currentTime = now();
		const quarantineUntil = new Date(
			currentTime.getTime() + matchKeyQuarantineMs(owner.network),
		);
		return runWithTransaction(
			adapter,
			async () => {
				await internalAdapter.lockPaymentIntent(attempt.payment_intent_id);
				const lockedAttempts =
					await internalAdapter.lockPaymentAttemptsForIntent(
						attempt.payment_intent_id,
					);
				const lockedAttempt =
					lockedAttempts.find((row) => row.id === attempt.id) ?? null;
				if (
					!lockedAttempt ||
					!isLivePaymentAttempt(lockedAttempt) ||
					lockedAttempt.flow !== "PAYER_TRANSFER"
				) {
					return { status: "skipped" as const, attemptId: attempt.id };
				}
				const expectedStepAmount =
					lockedAttempt.asset_amount - lockedAttempt.asset_offset;
				const receivedWholeStep =
					(lockedAttempt.asset_amount_received / asset.step) * asset.step;
				const remainderStepAmount = expectedStepAmount - receivedWholeStep;
				if (remainderStepAmount <= 0n) {
					return { status: "satisfied" as const, attemptId: lockedAttempt.id };
				}
				const rawAttemptId = stripPrefix(lockedAttempt.id);
				const existingKeys =
					internalAdapter.listPaymentAttemptMatchKeysForAttempt !== undefined
						? await internalAdapter.listPaymentAttemptMatchKeysForAttempt(
								rawAttemptId,
							)
						: [];
				const group = await internalAdapter.lockPaymentReservationGroup({
					provider: lockedAttempt.provider,
					network: lockedAttempt.network,
					account: lockedAttempt.account,
					asset_id: lockedAttempt.asset_id,
					step_amount: remainderStepAmount,
				});
				const activeSameGroup = existingKeys.find(
					(key) => key.active && key.group_id === group.id,
				);
				if (activeSameGroup) {
					const existingOffset = activeSameGroup.offset ?? 0n;
					return {
						status: "already_reserved" as const,
						attemptId: lockedAttempt.id,
						matchKey: activeSameGroup.match_key,
						amount: remainderStepAmount + existingOffset,
						offset: existingOffset,
					};
				}
				if (internalAdapter.releasePaymentAttemptMatchKeyById) {
					for (const key of existingKeys) {
						if (
							key.active &&
							key.group_id !== null &&
							key.group_id !== group.id
						) {
							await internalAdapter.releasePaymentAttemptMatchKeyById(key.id, {
								released_at: currentTime,
								quarantine_until: quarantineUntil,
							});
						}
					}
				}
				await internalAdapter.freePaymentAttemptMatchKeys(
					group.id,
					currentTime,
				);
				const groupKeys =
					internalAdapter.listPaymentAttemptMatchKeysForGroup !== undefined
						? await internalAdapter.listPaymentAttemptMatchKeysForGroup(
								group.id,
							)
						: await internalAdapter.listReservedPaymentAttemptMatchKeysForGroup(
								group.id,
							);
				const { reservedOffsets, lastReleasedAtByOffset } =
					summarizeGroupOffsets(groupKeys);
				const offset = allocateReservationOffset({
					step: asset.step,
					reservedOffsets,
					lastReleasedAtByOffset,
				});
				if (offset === null) {
					throw new ApiError(
						`All payment reservation slots for the remainder on ${owner.network.name} are temporarily in use. Retry shortly.`,
						"PAYMENT_RESERVATION_CAPACITY_EXHAUSTED",
						503,
						{ network: lockedAttempt.network, asset: lockedAttempt.asset_id },
					);
				}
				const remainderAmount = remainderStepAmount + offset;
				const matchKey = amountMatchKey({
					recipient: lockedAttempt.account,
					assetId: lockedAttempt.asset_id,
					amount: remainderAmount,
				});
				await internalAdapter.createPaymentAttemptMatchKey({
					attempt_id: rawAttemptId,
					provider: lockedAttempt.provider,
					network: lockedAttempt.network,
					match_key: matchKey,
					group_id: group.id,
					offset,
				});
				const currentNextAction = attemptNextAction(lockedAttempt);
				const updatedNextAction =
					currentNextAction?.type === "send_transfer"
						? formatNextAction(
								{
									type: "send_transfer",
									network: currentNextAction.network,
									assetId: currentNextAction.asset_id,
									recipient: currentNextAction.recipient,
									amount: remainderAmount,
									paymentUri: null,
									reference: currentNextAction.reference,
								},
								lockedAttempt.expires_at,
							)
						: formatNextAction(
								{
									type: "send_transfer",
									network: lockedAttempt.network,
									assetId: lockedAttempt.asset_id,
									recipient: lockedAttempt.account,
									amount: remainderAmount,
									paymentUri: null,
									reference: null,
								},
								lockedAttempt.expires_at,
							);
				const existingRaw = rawPayloadSchema.parse(lockedAttempt.raw);
				const updatedAttempt =
					await internalAdapter.updatePaymentAttemptStatusIfCurrent(
						lockedAttempt.id,
						[lockedAttempt.status],
						{
							status: lockedAttempt.status,
							next_action: updatedNextAction,
							raw: {
								...existingRaw,
								remainder_amount: remainderAmount.toString(),
								remainder_offset: offset.toString(),
								remainder_match_key: matchKey,
							},
						},
					);
				if (!updatedAttempt) {
					throw new Error(
						`Payment attempt ${lockedAttempt.id} changed status before remainder reservation completed`,
					);
				}
				return {
					status: "reserved" as const,
					attemptId: lockedAttempt.id,
					matchKey,
					amount: remainderAmount,
					offset,
				};
			},
			{ requireTransaction: true },
		);
	});
};

const recordSeenTransferOnReceipt = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
	seenTransfers: readonly (TransferFact & { trust: "seen" })[],
	checkedAt: Date,
	owner: NetworkOwner,
): Promise<number> => {
	const existingRaw = rawPayloadSchema.parse(receipt.raw_payload);
	const serializedSeen = seenTransfers.map((transfer) => ({
		transaction: transfer.transaction,
		receipt: transfer.receipt,
		network: transfer.network,
		asset_id: transfer.assetId,
		from: transfer.from,
		to: transfer.to,
		amount: transfer.amount.toString(),
		occurred_at: transfer.occurredAt.toISOString(),
		trust: transfer.trust,
	}));
	await internalAdapter.updatePaymentReceipt(receipt.id, {
		raw_payload: {
			...existingRaw,
			verification: {
				status: "pending",
				trust: "seen",
				checked_at: checkedAt.toISOString(),
				seen_transfers: serializedSeen,
			},
		},
	});

	let stored = seenTransfers.length;
	const currency = networkCurrency(owner.network);
	for (const transfer of seenTransfers) {
		const receiptKey = transferReceiptKey(transfer);
		if (receiptKey === receipt.provider_transaction_id) continue;
		const existingOther =
			await internalAdapter.findPaymentReceiptByProviderTransactionId(
				receipt.provider,
				receiptKey,
			);
		if (existingOther) continue;
		const asset = assetForNetwork(owner.network, transfer.assetId);
		if (!asset || currency === null) continue;
		const minorAmount = fromBaseUnits(transfer.amount, asset).value.amount;
		if (minorAmount <= 0) continue;
		let hasHeldMatch = false;
		if (internalAdapter.findHeldPaymentAttemptMatchKey) {
			for (const key of transfer.matchKeys) {
				if (
					await internalAdapter.findHeldPaymentAttemptMatchKey(
						receipt.provider,
						transfer.network,
						key,
					)
				) {
					hasHeldMatch = true;
					break;
				}
			}
		}
		const isLowValue =
			transfer.reviewReason === "low_value" ||
			(owner.network.flow === "PAYER_TRANSFER" &&
				transfer.amount < asset.min &&
				!hasHeldMatch);
		if (isLowValue) {
			type LowValueSeenPayload = {
				transaction: string;
				origin?: TransferFact["origin"];
				match_keys?: string[];
				transfer_facts: TransferFact["facts"];
			};
			const lowValuePayload: LowValueSeenPayload = {
				transaction: transfer.transaction,
				transfer_facts: transfer.facts,
			};
			if (transfer.origin !== null) {
				lowValuePayload.origin = transfer.origin;
			}
			if (transfer.matchKeys.length > 0) {
				lowValuePayload.match_keys = [...transfer.matchKeys];
			}
			await internalAdapter.createPaymentReceipt({
				provider: receipt.provider,
				network: transfer.network,
				asset_id: transfer.assetId,
				asset_amount: transfer.amount.toString(),
				provider_transaction_id: receiptKey,
				payment_reference: transfer.matchKeys[0] ?? receiptKey,
				amount: minorAmount,
				currency,
				provider_transaction_time: compactTimestamp(transfer.occurredAt),
				provider_recorded_at: Math.floor(transfer.occurredAt.getTime() / 1000),
				receiver_account_id: transfer.to,
				...receiptPayerFields(owner.network, transfer.from),
				payer_is_masked: false,
				status: "IGNORED",
				review_reason: "low_value",
				raw_payload: lowValuePayload,
			});
			stored += 1;
			continue;
		}
		const baseRawPayload = {
			transaction: transfer.transaction,
			verification: {
				status: "pending",
				trust: "seen",
				checked_at: checkedAt.toISOString(),
			},
			transfer_facts: transfer.facts,
		};
		const rawPayload =
			transfer.origin !== undefined
				? { ...baseRawPayload, origin: transfer.origin }
				: baseRawPayload;
		await internalAdapter.createPaymentReceipt({
			provider: receipt.provider,
			network: transfer.network,
			asset_id: transfer.assetId,
			asset_amount: transfer.amount.toString(),
			provider_transaction_id: receiptKey,
			payment_reference: transfer.matchKeys[0] ?? receipt.payment_reference,
			amount: minorAmount,
			currency,
			provider_transaction_time: compactTimestamp(transfer.occurredAt),
			provider_recorded_at: Math.floor(transfer.occurredAt.getTime() / 1000),
			receiver_account_id: transfer.to,
			...receiptPayerFields(owner.network, transfer.from),
			payer_is_masked: false,
			raw_payload: rawPayload,
		});
		stored += 1;
	}
	return stored;
};

export const handleReceiptVerify = async (
	data: ReceiptVerifyJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter } = deps;
	const receipt = await internalAdapter.findPaymentReceiptById(data.receipt_id);
	if (!receipt) {
		if (data.callback && deps.verifyReceiptCallback) {
			const verifyCallback = deps.verifyReceiptCallback;
			const callbackData = data.callback;
			const intent = internalAdapter.findPaymentIntentById
				? await internalAdapter.findPaymentIntentById(
						callbackData.payment_intent_id,
					)
				: null;
			const testClockId = intent?.test_clock_id ?? null;
			return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
				const outcome = await verifyCallback(
					{
						attempt: data.attempt ?? 0,
						callback: callbackData,
					},
					async (nextData, delayMs) => {
						await rescheduleActiveOrEnqueue(
							deps,
							receiptVerifyJobId(nextData.receipt_id),
							{ type: "receipt_verify", data: nextData },
							delayMs,
							async (queues, delay) => {
								await scheduleReceiptVerifyJob(queues, nextData, delay);
							},
						);
					},
				);
				return { status: "callback_verified" as const, outcome };
			});
		}
		return { status: "missing" as const };
	}

	const intent =
		receipt.payment_intent_id && internalAdapter.findPaymentIntentById
			? await internalAdapter.findPaymentIntentById(receipt.payment_intent_id)
			: null;
	const testClockId = intent?.test_clock_id ?? null;
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? receipt.network,
			receipt.provider,
			testClockId,
		);
		const timing = owner.adapter.describe().timing;
		const flow: AttemptFlow = data.flow ?? "UNSOLICITED";
		const schedule = timing.receiptChecksAfterMs[flow] ?? [];
		const step = data.attempt ?? 0;
		const currentTime = now();

		const storedRaw = rawPayloadSchema.parse(receipt.raw_payload);
		const storedTransaction = z
			.string()
			.min(1)
			.safeParse(storedRaw.transaction);
		const lookupTransaction = storedTransaction.success
			? storedTransaction.data
			: receipt.provider_transaction_id;
		const storedOrigin = z
			.object({
				source: z.number(),
				blockId: z.string(),
			})
			.safeParse(storedRaw.origin);
		const storedEvents = await loadStoredFacts(internalAdapter, {
			receipt_number: receipt.provider_transaction_id,
		});
		const calls = context.paymentRegistry.callsFor(owner.adapter);
		const outcome = await calls.lookup(
			{
				network: receipt.network,
				transaction: lookupTransaction,
				flow,
				purpose: receipt.status === "SETTLED" ? "recheck" : "settle",
				prior: storedOrigin.success ? storedOrigin.data : null,
				events: storedEvents,
				now: currentTime,
			},
			deps.signal,
		);

		if (!outcome.ok) {
			const { counts, alert } = countSettleCheck(
				data.checks,
				foldSettleChecks([{ source: "lookup", outcome: "unavailable" }]),
				currentTime.getTime(),
			);
			const unavailableSince =
				counts.unavailable_since ?? counts.first_checked_at;
			const unavailableDurationMs = Math.max(
				0,
				currentTime.getTime() - unavailableSince,
			);
			if (alert) {
				context.logger.error(
					"Settle checks for this receipt could not run for 30 minutes; the payment network is unreachable",
					{
						domain: "payment",
						action: "receipt.verify_unavailable_alert",
						outcome: "failed",
						provider: { provider: receipt.provider },
						details: {
							code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
							receipt_id: receipt.id,
							network: receipt.network,
							unavailable_checks: counts.unavailable_checks,
							failed_checks: counts.failed_checks,
							unavailable_since: new Date(unavailableSince).toISOString(),
							unavailable_duration_ms: unavailableDurationMs,
							failure_kind: outcome.failure.kind,
						},
					},
				);
			}
			const nextData: ReceiptVerifyJobData = {
				receipt_id: receipt.id,
				attempt: step,
				flow,
				network: receipt.network,
				checks: counts,
				retry: true,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				receiptVerifyJobId(receipt.id),
				{ type: "receipt_verify", data: nextData },
				UNAVAILABLE_CHECK_RETRY_MS,
				async (queues, delay) => {
					await scheduleReceiptVerifyJob(queues, nextData, delay);
				},
			);
			return {
				status: "unavailable_retry_scheduled" as const,
				receiptId: receipt.id,
				counts,
				alert,
				nextDelayMs: UNAVAILABLE_CHECK_RETRY_MS,
			};
		}

		if (outcome.value.status === "final") {
			if (receipt.status === "SETTLED" && receipt.payment_intent_id) {
				const attempts = await internalAdapter.listPaymentAttemptsForIntent(
					receipt.payment_intent_id,
				);
				const matched = attempts.find((row) => row.receipt_id === receipt.id);
				const asset = assetForNetwork(owner.network, receipt.asset_id);
				const contradicted =
					outcome.value.transfers.length === 0 ||
					(asset !== null &&
						outcome.value.transfers.every(
							(transfer) =>
								fromBaseUnits(transfer.amount, asset).value.amount !==
								receipt.amount,
						));
				if (contradicted && matched) {
					await internalAdapter.updatePaymentAttemptStatusIfCurrent(
						matched.id,
						[matched.status],
						{
							status: matched.status,
							reconciliation_required_at: currentTime,
						},
					);
				}
				return {
					status: contradicted
						? ("contradicted" as const)
						: ("verified" as const),
					receiptId: receipt.id,
				};
			}

			const matchedTransfer = outcome.value.transfers.find(
				(transfer) =>
					(transferReceiptKey(transfer) === receipt.provider_transaction_id ||
						transfer.receipt === receipt.provider_transaction_id) &&
					transfer.assetId === receipt.asset_id &&
					transfer.amount.toString() === receipt.asset_amount,
			);
			if (!matchedTransfer) {
				await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
				return {
					status: "needs_review" as const,
					receiptId: receipt.id,
					seenTransfers: 0,
					settled: false,
				};
			}
			const settlement = await matchAndSettleVerifiedReceipt(
				deps,
				matchedTransfer.reviewReason === "low_value"
					? { ...receipt, review_reason: "low_value" }
					: receipt,
				owner,
				currentTime,
				`receipt-verify:${receipt.id}`,
				matchedTransfer.transaction,
				matchedTransfer.matchKeys,
			);
			return {
				status: "final" as const,
				receiptId: receipt.id,
				transfers: outcome.value.transfers.length,
				matched: settlement.matched,
				paymentIntentId: settlement.paymentIntentId,
			};
		}

		if (outcome.value.status === "pending") {
			const { counts } = countSettleCheck(
				data.checks,
				foldSettleChecks([{ source: "lookup", outcome: "inconclusive" }]),
				currentTime.getTime(),
			);
			const seenTransfers = outcome.value.transfers.filter(
				(transfer) => transfer.trust === "seen",
			);
			if (seenTransfers.length > 0) {
				await recordSeenTransferOnReceipt(
					internalAdapter,
					receipt,
					seenTransfers,
					currentTime,
					owner,
				);
			}
			if (step + 1 < schedule.length) {
				const nextDelayMs = schedule[step + 1]!;
				const nextData: ReceiptVerifyJobData = {
					receipt_id: receipt.id,
					attempt: step + 1,
					flow,
					network: receipt.network,
					checks: counts,
					retry: false,
				};
				await rescheduleActiveOrEnqueue(
					deps,
					receiptVerifyJobId(receipt.id),
					{ type: "receipt_verify", data: nextData },
					nextDelayMs,
					async (queues, delay) => {
						await scheduleReceiptVerifyJob(queues, nextData, delay);
					},
				);
				return {
					status: "pending" as const,
					receiptId: receipt.id,
					seenTransfers: seenTransfers.length,
					settled: false,
					counts,
					nextDelayMs,
				};
			}
			await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
			return {
				status: "needs_review" as const,
				receiptId: receipt.id,
				seenTransfers: seenTransfers.length,
				settled: false,
				counts,
			};
		}

		if (
			owner.network.flow === "PAYER_TRANSFER" &&
			receipt.status === "DETECTED"
		) {
			await applyDroppedReceiptGrace(
				deps,
				receipt.provider,
				[receipt.provider_transaction_id],
				currentTime,
			);
		}

		const { counts } = countSettleCheck(
			data.checks,
			foldSettleChecks([{ source: "lookup", outcome: "failed" }]),
			currentTime.getTime(),
		);
		if (step + 1 < schedule.length) {
			const nextDelayMs = schedule[step + 1]!;
			const nextData: ReceiptVerifyJobData = {
				receipt_id: receipt.id,
				attempt: step + 1,
				flow,
				network: receipt.network,
				checks: counts,
				retry: false,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				receiptVerifyJobId(receipt.id),
				{ type: "receipt_verify", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await scheduleReceiptVerifyJob(queues, nextData, delay);
				},
			);
			return {
				status: "retry_scheduled" as const,
				receiptId: receipt.id,
				counts,
				nextDelayMs,
			};
		}

		await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
		return { status: "needs_review" as const, receiptId: receipt.id, counts };
	});
};

export const handleReceiptRecheck = async (
	data: ReceiptRecheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter } = deps;
	const receipt = await internalAdapter.findPaymentReceiptById(data.receipt_id);
	if (!receipt) return { status: "missing" as const };
	if (receipt.status !== "SETTLED") {
		return { status: "skipped" as const, receiptId: receipt.id };
	}

	const intent =
		receipt.payment_intent_id && internalAdapter.findPaymentIntentById
			? await internalAdapter.findPaymentIntentById(receipt.payment_intent_id)
			: null;
	const testClockId = intent?.test_clock_id ?? null;

	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? receipt.network,
			receipt.provider,
			testClockId,
		);
		const currentTime = now();
		const storedRaw = rawPayloadSchema.parse(receipt.raw_payload);
		const storedTransaction = z
			.string()
			.min(1)
			.safeParse(storedRaw.transaction);
		const lookupTransaction = storedTransaction.success
			? storedTransaction.data
			: receipt.provider_transaction_id;
		const storedOrigin = z
			.object({
				source: z.number(),
				blockId: z.string(),
			})
			.safeParse(storedRaw.origin);
		const storedEvents = await loadStoredFacts(internalAdapter, {
			receipt_number: receipt.provider_transaction_id,
		});
		const calls = context.paymentRegistry.callsFor(owner.adapter);
		const outcome = await calls.lookup(
			{
				network: receipt.network,
				transaction: lookupTransaction,
				purpose: "recheck",
				prior: storedOrigin.success ? storedOrigin.data : null,
				events: storedEvents,
				now: currentTime,
			},
			deps.signal,
		);

		if (!outcome.ok) {
			const { counts, alert } = countSettleCheck(
				data.checks,
				foldSettleChecks([{ source: "recheck", outcome: "unavailable" }]),
				currentTime.getTime(),
			);
			const unavailableSince =
				counts.unavailable_since ?? counts.first_checked_at;
			const unavailableDurationMs = Math.max(
				0,
				currentTime.getTime() - unavailableSince,
			);
			if (alert) {
				context.logger.error(
					"Post-settle receipt rechecks could not run for 30 minutes; the payment network is unreachable",
					{
						domain: "payment",
						action: "receipt.recheck_unavailable_alert",
						outcome: "failed",
						provider: { provider: receipt.provider },
						details: {
							code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
							receipt_id: receipt.id,
							network: receipt.network,
							unavailable_checks: counts.unavailable_checks,
							failed_checks: counts.failed_checks,
							unavailable_since: new Date(unavailableSince).toISOString(),
							unavailable_duration_ms: unavailableDurationMs,
							failure_kind: outcome.failure.kind,
						},
					},
				);
			}
			const nextData: ReceiptRecheckJobData = {
				receipt_id: receipt.id,
				network: receipt.network,
				checks: counts,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				receiptRecheckJobId(receipt.id),
				{ type: "receipt_recheck", data: nextData },
				UNAVAILABLE_CHECK_RETRY_MS,
				async (queues, delay) => {
					await scheduleReceiptRecheckJob(queues, nextData, delay);
				},
			);
			return {
				status: "unavailable" as const,
				receiptId: receipt.id,
				counts,
				alert,
			};
		}

		const verified =
			outcome.value.status === "final" &&
			outcome.value.transfers.some(
				(transfer) =>
					(transfer.receipt === receipt.provider_transaction_id ||
						transfer.transaction === lookupTransaction) &&
					transfer.assetId === receipt.asset_id &&
					transfer.amount.toString() === receipt.asset_amount,
			);

		if (verified) {
			context.logger.info("Post-settle 24-hour receipt recheck verified", {
				domain: "payment",
				action: "receipt.recheck",
				outcome: "success",
				provider: { provider: receipt.provider },
				details: {
					receipt_id: receipt.id,
					network: receipt.network,
					recheck_status: "verified",
					prior_source: storedOrigin.success ? storedOrigin.data.source : null,
				},
			});
			return { status: "verified" as const, receiptId: receipt.id };
		}

		await internalAdapter.flagSettledPaymentReceiptNeedsReview(
			receipt.id,
			"settled_transfer_missing",
		);
		if (receipt.payment_intent_id) {
			const attempts = await internalAdapter.listPaymentAttemptsForIntent(
				receipt.payment_intent_id,
			);
			const matched = attempts.find((row) => row.receipt_id === receipt.id);
			if (matched) {
				await internalAdapter.updatePaymentAttemptStatusIfCurrent(
					matched.id,
					[matched.status],
					{
						status: matched.status,
						reconciliation_required_at: currentTime,
					},
				);
			}
		}

		context.logger.error(
			"Post-settle 24-hour recheck did not find the settled transfer on chain; flagged for review without writing a ledger entry",
			{
				domain: "payment",
				action: "receipt.recheck_missing",
				outcome: "failed",
				provider: { provider: receipt.provider },
				details: {
					receipt_id: receipt.id,
					network: receipt.network,
					review_reason: "settled_transfer_missing",
					lookup_status: outcome.value.status,
					prior_source: storedOrigin.success ? storedOrigin.data.source : null,
				},
			},
		);

		return {
			status: "flagged_missing" as const,
			receiptId: receipt.id,
			reviewReason: "settled_transfer_missing" as const,
		};
	});
};

const checkX402Network = async (
	adapter: PaymentProviderAdapter,
	data: NetworkCheckJobData,
	deps: NeutralJobDependencies,
	currentTime: Date,
) => {
	const facilitator = deps.context.x402Facilitator ?? null;
	if (adapter.x402Check === undefined || facilitator === null) return null;
	const timeout = AbortSignal.timeout(X402_CHECK_TIMEOUT_MS);
	const signal =
		deps.signal === undefined
			? timeout
			: AbortSignal.any([deps.signal, timeout]);
	const checked = await adapter.x402Check({ network: data.network }, signal);
	if (checked === null) return null;
	const { network } = checked;
	const check =
		checked.check.outcome === "passed"
			? await checkX402Facilitator(
					facilitator,
					network,
					data.x402_origin ?? null,
					deps.signal,
				)
			: checked.check;
	const transition = await deps.internalAdapter.recordProviderNetworkHealth({
		provider: X402_HEALTH_PROVIDER,
		network,
		outcome: check.outcome,
		code: check.code,
		holdSettlement: checked.check.holdSettlement,
		checkedAt: currentTime,
	});
	const { counts, alert } = countSettleCheck(
		data.x402_checks,
		foldSettleChecks([
			{
				source: "x402",
				outcome:
					check.outcome === "passed"
						? "confirmed"
						: check.outcome === "failed"
							? "failed"
							: "unavailable",
			},
		]),
		currentTime.getTime(),
	);
	if (alert) {
		const unavailableSince = counts.unavailable_since ?? currentTime.getTime();
		deps.context.logger.error(
			"x402 token checks could not run for 30 minutes; no source answered",
			{
				domain: "payment",
				action: "x402.network_check_unavailable_alert",
				outcome: "failed",
				provider: { provider: data.provider },
				details: {
					code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
					network,
					unavailable_checks: counts.unavailable_checks,
					failed_checks: counts.failed_checks,
					unavailable_since: new Date(unavailableSince).toISOString(),
					unavailable_duration_ms: currentTime.getTime() - unavailableSince,
				},
			},
		);
	}
	return {
		network,
		outcome: check.outcome,
		code: check.code,
		status: transition.record?.status ?? ("unchecked" as const),
		counts,
		alert,
		origin:
			check.outcome === "passed"
				? facilitator.origin
				: (data.x402_origin ?? null),
	};
};

const releaseSettlementHeldReceipts = async (
	deps: NeutralJobDependencies,
	owner: NetworkOwner,
	currentTime: Date,
): Promise<{ released: number; settled: number }> => {
	const held = await deps.internalAdapter.listPaymentReceiptsInReview({
		provider: owner.adapter.id,
		network: owner.network.id,
		review_reason: SETTLEMENT_HELD_REVIEW_REASON,
		limit: SETTLEMENT_HELD_RELEASE_LIMIT,
	});
	let settled = 0;
	for (const receipt of held) {
		const result = await matchAndSettleVerifiedReceipt(
			deps,
			receipt,
			owner,
			currentTime,
			`settlement-hold-released:${receipt.id}`,
		).catch((error) => {
			deps.context.logger.warn(
				"Could not match a receipt held for settlement after its network recovered",
				{
					domain: "payment",
					action: "receipt.settlement_hold_release",
					outcome: "failed",
					provider: { provider: receipt.provider },
					details: { receipt_id: receipt.id, network: receipt.network },
					error,
				},
			);
			return null;
		});
		if (result?.matched === true) settled += 1;
	}
	return { released: held.length, settled };
};

export const handleNetworkCheck = async (
	data: NetworkCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const {
		context,
		adapter: dbAdapter,
		internalAdapter,
		queues,
		apiVersion,
	} = deps;
	const hasProvider = context.paymentRegistry.has(data.provider);
	const adapter = hasProvider
		? context.paymentRegistry.adapter(data.provider)
		: null;
	const network =
		adapter
			?.describe()
			.networks.find((candidate) => candidate.id === data.network) ?? null;
	if (!adapter || !network) {
		const redis = deps.redis !== undefined ? deps.redis : getOptionalRedis();
		if (await hasWorkerHeartbeat(redis, data.provider, data.slug)) {
			return delayUnresolvableNetwork(
				deps.job,
				deps.token,
				data.network,
				context,
			);
		}
		return {
			status: "skipped" as const,
			reason: hasProvider
				? ("network_inactive" as const)
				: ("provider_inactive" as const),
		};
	}

	const currentTime = now();
	const calls = context.paymentRegistry.callsFor(adapter);
	const checkOutcome = await calls.check(
		{ network: data.network },
		deps.signal,
	);
	const outcome = checkOutcome.ok ? checkOutcome.value.outcome : "inconclusive";
	const code = checkOutcome.ok
		? checkOutcome.value.code
		: checkOutcome.failure.kind;
	const results = checkOutcome.ok ? checkOutcome.value.results : [];
	const latestTime = checkOutcome.ok ? checkOutcome.value.latestTime : null;
	const holdSettlement = checkOutcome.ok
		? checkOutcome.value.holdSettlement
		: undefined;

	const recordAndExtend = async () => {
		const transition = await internalAdapter.recordProviderNetworkHealth({
			provider: data.provider,
			network: data.network,
			outcome,
			code,
			holdSettlement,
			checkedAt: currentTime,
		});
		const extended =
			transition.transition === "recovered" &&
			transition.record &&
			transition.outageDurationMs > 0
				? await internalAdapter.extendLivePayerTransferAttemptsForNetwork(
						data.provider,
						data.network,
						transition.outageDurationMs,
						currentTime,
					)
				: [];
		return { transition, extended };
	};
	const { transition, extended } = await runWithTransaction(
		dbAdapter,
		recordAndExtend,
	);

	const targetQueues = queues ?? context.internalQueues;
	const dispatchContext =
		targetQueues && !context.internalQueues
			? { ...context, internalQueues: targetQueues }
			: context;

	const extendedAttempts = extended.length;
	let heldReleased = { released: 0, settled: 0 };
	if (transition.transition === "became_unhealthy" && transition.record) {
		const outageStartedAt = transition.record.outage_started_at ?? currentTime;
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PROVIDER_NETWORK_UNHEALTHY,
			data: {
				provider: data.provider,
				network: data.network,
				code: transition.record.code,
				checked_at: Math.floor(currentTime.getTime() / 1000),
				outage_started_at: Math.floor(outageStartedAt.getTime() / 1000),
			},
			object_type: "provider_network",
			object_id: `${data.provider}:${data.network}`,
			api_version: apiVersion,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PROVIDER_NETWORK_UNHEALTHY,
				`${data.provider}:${data.network}:${outageStartedAt.getTime()}`,
			),
		});
		if (targetQueues) {
			await enqueueWebhookDeliveriesForEvent(event, dispatchContext).catch(
				(error) => {
					context.logger.warn(
						"Could not enqueue webhook deliveries for provider.network_unhealthy",
						{
							event: { id: event.id, type: event.type },
							error,
						},
					);
				},
			);
		}
	} else if (transition.transition === "recovered" && transition.record) {
		if (network.flow === "PAYER_TRANSFER") {
			heldReleased = await releaseSettlementHeldReceipts(
				deps,
				{ adapter, network },
				currentTime,
			);
		}
		const healthySince = transition.record.healthy_since ?? currentTime;
		if (targetQueues) {
			for (const attempt of extended) {
				const expireAt = attempt.watch_until ?? attempt.expires_at;
				if (expireAt !== null) {
					await scheduleAttemptExpireJob(
						targetQueues,
						{ attempt_id: attempt.id, network: attempt.network },
						expireAt,
					);
				}
			}
		}
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PROVIDER_NETWORK_RECOVERED,
			data: {
				provider: data.provider,
				network: data.network,
				checked_at: Math.floor(currentTime.getTime() / 1000),
				healthy_since: Math.floor(healthySince.getTime() / 1000),
				outage_started_at: transition.previousOutageStartedAt
					? Math.floor(transition.previousOutageStartedAt.getTime() / 1000)
					: null,
				outage_duration_ms: transition.outageDurationMs,
			},
			object_type: "provider_network",
			object_id: `${data.provider}:${data.network}`,
			api_version: apiVersion,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PROVIDER_NETWORK_RECOVERED,
				`${data.provider}:${data.network}:${healthySince.getTime()}`,
			),
		});
		if (targetQueues) {
			await enqueueWebhookDeliveriesForEvent(event, dispatchContext).catch(
				(error) => {
					context.logger.warn(
						"Could not enqueue webhook deliveries for provider.network_recovered",
						{
							event: { id: event.id, type: event.type },
							error,
						},
					);
				},
			);
		}
	}

	const x402 = await checkX402Network(adapter, data, deps, currentTime);

	const nextEveryMs =
		transition.record?.status === "healthy"
			? NETWORK_CHECK_HEALTHY_EVERY_MS
			: NETWORK_CHECK_UNHEALTHY_EVERY_MS;
	if (targetQueues) {
		await upsertNetworkCheckScheduler(
			targetQueues,
			x402 === null
				? data
				: { ...data, x402_checks: x402.counts, x402_origin: x402.origin },
			nextEveryMs,
		).catch(() => null);
	}

	const failedChecks = results.filter(
		(entry) => entry.status === "fail",
	).length;
	const warnedChecks = results.filter(
		(entry) => entry.status === "warn",
	).length;
	const latestBlockAgeSeconds =
		latestTime !== null
			? Math.floor((currentTime.getTime() - latestTime.getTime()) / 1000)
			: null;
	context.logger.info("Completed provider network health check", {
		domain: "payment",
		action: "provider.network_check",
		outcome: outcome === "passed" ? "success" : "degraded",
		provider: { provider: data.provider },
		details: {
			network: data.network,
			slug: data.slug,
			check_outcome: outcome,
			health_status: transition.record?.status ?? "unchecked",
			health_code: transition.record?.code ?? code,
			transition: transition.transition,
			outage_duration_ms: transition.outageDurationMs,
			extended_attempts: extendedAttempts,
			held_receipts_released: heldReleased.released,
			held_receipts_settled: heldReleased.settled,
			checks_total: results.length,
			checks_failed: failedChecks,
			checks_warned: warnedChecks,
			latest_block_time: latestTime?.toISOString() ?? null,
			latest_block_age_seconds: latestBlockAgeSeconds,
			next_check_every_ms: nextEveryMs,
		},
	});

	return {
		status: transition.record?.status ?? ("unchecked" as const),
		outcome,
		code: transition.record?.code ?? code,
		transition: transition.transition,
		outageDurationMs: transition.outageDurationMs,
		extendedAttempts,
		heldReleased,
		nextEveryMs,
		results,
		x402,
	};
};

export const applyDroppedReceiptGrace = async (
	deps: Pick<NeutralJobDependencies, "internalAdapter" | "queues" | "context">,
	provider: string,
	droppedReceipts: readonly string[],
	currentTime: Date,
): Promise<number> => {
	if (droppedReceipts.length === 0) return 0;
	const { internalAdapter, context } = deps;
	const queues = deps.queues ?? context.internalQueues;
	const minWatchUntil = new Date(
		currentTime.getTime() + DROPPED_RECEIPT_WATCH_GRACE_MS,
	);
	let extendedCount = 0;

	for (const droppedId of droppedReceipts) {
		const receipt =
			(await internalAdapter.findPaymentReceiptByProviderTransactionId(
				provider,
				droppedId,
			)) ?? (await internalAdapter.findPaymentReceiptById(droppedId));
		if (!receipt) continue;

		const candidateAttempts: PaymentAttemptRecord[] = [];
		if (receipt.payment_intent_id) {
			const attempts = await internalAdapter.listPaymentAttemptsForIntent(
				receipt.payment_intent_id,
			);
			for (const attempt of attempts) {
				if (
					attempt.flow === "PAYER_TRANSFER" &&
					attempt.network === receipt.network &&
					isLivePaymentAttempt(attempt)
				) {
					candidateAttempts.push(attempt);
				}
			}
		} else if (internalAdapter.findHeldPaymentAttemptMatchKey) {
			const heldKey = await internalAdapter.findHeldPaymentAttemptMatchKey(
				receipt.provider,
				receipt.network,
				receipt.payment_reference,
			);
			if (heldKey) {
				const attempt = await internalAdapter.findPaymentAttempt(
					heldKey.attempt_id,
				);
				if (
					attempt &&
					attempt.flow === "PAYER_TRANSFER" &&
					attempt.network === receipt.network &&
					isLivePaymentAttempt(attempt)
				) {
					candidateAttempts.push(attempt);
				}
			}
		}

		for (const attempt of candidateAttempts) {
			const previousWatchUntilMs = attempt.watch_until?.getTime() ?? null;
			const updated = await internalAdapter.extendAttemptWatchUntil(
				attempt.id,
				minWatchUntil,
			);
			const actuallyExtended =
				updated !== null &&
				updated.watch_until !== null &&
				(previousWatchUntilMs === null ||
					updated.watch_until.getTime() > previousWatchUntilMs);
			if (actuallyExtended && updated.watch_until !== null) {
				extendedCount += 1;
				if (queues) {
					await scheduleAttemptExpireJob(
						queues,
						{ attempt_id: updated.id, network: updated.network },
						updated.watch_until,
					);
				}
			}
		}
	}

	return extendedCount;
};

export const handleObserve = async (
	data: ObserveJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter, queues } = deps;
	const adapter = context.paymentRegistry
		.router()
		.byStream(data.provider, data.stream);
	if (!adapter || !adapter.observe) {
		return delayUnresolvableNetwork(
			deps.job,
			deps.token,
			data.network ?? `${data.provider}:${data.stream}`,
			context,
		);
	}
	const stream = adapter.observe
		.streams()
		.find((candidate) => candidate.id === data.stream);
	if (!stream) {
		return delayUnresolvableNetwork(
			deps.job,
			deps.token,
			data.network ?? `${data.provider}:${data.stream}`,
			context,
		);
	}
	const adapterNetwork = adapter
		.describe()
		.networks.find((candidate) => candidate.id === stream.network);
	const owner = adapterNetwork
		? { adapter, network: adapterNetwork }
		: await resolveNetworkOrDelay(deps, stream.network);
	const asset = owner.network.assets[0];
	const account = owner.network.accounts[0];
	const currency = networkCurrency(owner.network);
	if (!asset || !account || currency === null) {
		return { status: "skipped" as const, reason: "network_incomplete" };
	}
	const calls = context.paymentRegistry.callsFor(adapter);
	const currentTime = now();
	return readWindowStream({
		provider: adapter.id,
		stream,
		account,
		now: currentTime,
		head: (streamId, asOf) => calls.head(streamId, asOf, deps.signal),
		scan: (input) => calls.scan(input, deps.signal),
		storeFacts: (facts) =>
			ingestObservedTransfers({
				context,
				provider: adapter.id,
				kind: stream.id,
				asset,
				assetFor: (assetId) => assetForNetwork(owner.network, assetId),
				currency,
				now: currentTime,
				facts,
				apply: async (fact) => {
					const receiptKey = transferReceiptKey(fact);
					const existing =
						await internalAdapter.findPaymentReceiptByProviderTransactionId(
							adapter.id,
							receiptKey,
						);
					if (
						existing &&
						(existing.status === "SETTLED" ||
							existing.status === "HELD" ||
							existing.status === "IGNORED" ||
							fact.trust === "seen")
					) {
						return "duplicate";
					}
					const factAsset =
						assetForNetwork(owner.network, fact.assetId) ?? asset;
					const minorAmount = fromBaseUnits(fact.amount, factAsset).value
						.amount;
					if (minorAmount <= 0) return "duplicate";
					let hasHeldMatch = false;
					if (internalAdapter.findHeldPaymentAttemptMatchKey) {
						for (const key of fact.matchKeys) {
							if (
								await internalAdapter.findHeldPaymentAttemptMatchKey(
									adapter.id,
									fact.network,
									key,
								)
							) {
								hasHeldMatch = true;
								break;
							}
						}
					}
					const isLowValue =
						fact.reviewReason === "low_value" ||
						(owner.network.flow === "PAYER_TRANSFER" &&
							fact.amount < factAsset.min &&
							!hasHeldMatch);
					type ObservedTransferRawPayload = {
						transaction: string;
						origin?: TransferFact["origin"];
						match_keys?: string[];
					};
					const observeBase: ObservedTransferRawPayload = {
						transaction: fact.transaction,
					};
					if (fact.origin !== null) {
						observeBase.origin = fact.origin;
					}
					if (fact.matchKeys.length > 0) {
						observeBase.match_keys = [...fact.matchKeys];
					}
					if (isLowValue) {
						if (!existing) {
							await internalAdapter.createPaymentReceipt({
								provider: adapter.id,
								network: fact.network,
								asset_id: fact.assetId,
								asset_amount: fact.amount.toString(),
								provider_transaction_id: receiptKey,
								payment_reference: fact.matchKeys[0] ?? receiptKey,
								amount: minorAmount,
								currency,
								provider_transaction_time: compactTimestamp(fact.occurredAt),
								provider_recorded_at: Math.floor(
									fact.occurredAt.getTime() / 1000,
								),
								receiver_account_id: fact.to,
								...receiptPayerFields(owner.network, fact.from),
								payer_is_masked: false,
								status: "IGNORED",
								review_reason: "low_value",
								raw_payload: observeBase,
							});
						} else if (existing.status === "DETECTED") {
							await internalAdapter.updatePaymentReceipt(existing.id, {
								status: "IGNORED",
								review_reason: "low_value",
								raw_payload: observeBase,
							});
						}
						return "unmatched";
					}
					const observeRawPayload =
						fact.trust === "seen"
							? {
									...observeBase,
									verification: {
										status: "pending",
										trust: "seen",
										checked_at: currentTime.toISOString(),
									},
								}
							: observeBase;
					const receipt =
						existing ??
						(await internalAdapter.createPaymentReceipt({
							provider: adapter.id,
							network: fact.network,
							asset_id: fact.assetId,
							asset_amount: fact.amount.toString(),
							provider_transaction_id: receiptKey,
							payment_reference: fact.matchKeys[0] ?? receiptKey,
							amount: minorAmount,
							currency,
							provider_transaction_time: compactTimestamp(fact.occurredAt),
							provider_recorded_at: Math.floor(
								fact.occurredAt.getTime() / 1000,
							),
							receiver_account_id: fact.to,
							...receiptPayerFields(owner.network, fact.from),
							payer_is_masked: false,
							raw_payload: observeRawPayload,
						}));
					if (fact.trust === "seen") {
						const targetQueues = queues ?? context.internalQueues;
						if (targetQueues) {
							await enqueueReceiptVerifyJob(targetQueues, {
								receipt_id: receipt.id,
								attempt: 0,
								flow: owner.network.flow,
								network: fact.network,
							});
						}
						return "unmatched";
					}
					const settled = await matchAndSettleVerifiedReceipt(
						deps,
						receipt,
						owner,
						currentTime,
						`observe:${adapter.id}:${stream.id}:${receiptKey}`,
						fact.transaction,
						fact.matchKeys,
					);
					return settled.matched ? "recovered" : "unmatched";
				},
			}),
		onDropped: async (dropped) => {
			await applyDroppedReceiptGrace(deps, adapter.id, dropped, currentTime);
		},
		cursors: internalAdapter,
		logger: context.logger,
	});
};

const transitionSendState = (
	current: ProviderRequestStatus,
	event: {
		type: "SEND" | "ANSWER" | "OUTCOME_UNKNOWN" | "RELEASE" | "EXHAUST";
	},
): ProviderRequestStatus | null =>
	canTransitionProviderRequest(current, event)
		? transitionProviderRequest(current, event)
		: null;

const resolveSettledReceiptIdForRefund = async (
	internalAdapter: InternalAdapter,
	paymentIntentId: string,
	latestAttempt: PaymentAttemptRecord | undefined,
): Promise<string | null> => {
	if (latestAttempt?.receipt_id) {
		const byId = await internalAdapter.findPaymentReceiptById(
			latestAttempt.receipt_id,
		);
		if (byId) return byId.provider_transaction_id;
	}
	if (internalAdapter.findSettledReceiptForPaymentIntent) {
		const settled =
			await internalAdapter.findSettledReceiptForPaymentIntent(paymentIntentId);
		if (settled) return settled.provider_transaction_id;
	}
	return null;
};

type RefundFailDependencies = Pick<
	NeutralJobDependencies,
	"context" | "adapter" | "internalAdapter" | "apiVersion"
>;

const failRefundReceiptNeverArrived = async (
	{ context, adapter, internalAdapter, apiVersion }: RefundFailDependencies,
	refundId: string,
	requestId: string,
) =>
	(
		await atomicStateChange(adapter, internalAdapter, {
			requireTransaction: true,
			execute: async () => {
				const locked = await internalAdapter.lockRefund(refundId);
				const lockedState = await internalAdapter.findRefundSendState(refundId);
				if (
					!locked ||
					lockedState?.send_status !== ProviderRequestStatus.NOT_SENT ||
					!isAwaitingReceipt(locked) ||
					!isReceiptWaitOver(locked, now())
				) {
					return null;
				}
				const attempts = await internalAdapter.listPaymentAttemptsForIntent(
					locked.payment_intent_id,
				);
				if (
					(await resolveSettledReceiptIdForRefund(
						internalAdapter,
						locked.payment_intent_id,
						attempts[attempts.length - 1],
					)) !== null
				) {
					return null;
				}
				const lastError = paymentErrorForOwner(
					context.paymentRegistry,
					{ provider: locked.provider },
					"reversal_receipt_not_found",
					now(),
				);
				const failed = await internalAdapter.updateRefundStatusIfCurrent(
					refundId,
					REFUND_FAILED_SOURCES,
					{
						status: RefundStatus.FAILED,
						send_status: ProviderRequestStatus.EXHAUSTED,
						failed_at: now(),
						last_error: lastError,
					},
				);
				return failed ? { refund: failed, lastError } : null;
			},
			event: (failed) =>
				failed
					? {
							type: EventsEnum.REFUND_FAILED,
							data: { refund: failed.refund, error: failed.lastError },
							object_type: "refund",
							object_id: failed.refund.id,
							api_version: apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.REFUND_FAILED,
								`${failed.refund.id}:failed`,
							),
						}
					: null,
		})
	).result;

export const expireRefundAwaitingReceipt = (
	deps: RefundFailDependencies,
	refund: RefundResponse,
) =>
	runWithOptionalRowClock(
		deps.internalAdapter,
		refund.test_clock_id,
		async () => {
			if (!isAwaitingReceipt(refund) || !isReceiptWaitOver(refund, now())) {
				return null;
			}
			return failRefundReceiptNeverArrived(
				deps,
				refund.id,
				`refund-sweep:${refund.id}`,
			);
		},
	);

export const handleRefundSend = async (
	data: RefundSendJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, adapter, internalAdapter, queues, apiVersion } = deps;
	const refund = await internalAdapter.findRefundById(data.refund_id);
	const sendState = await internalAdapter.findRefundSendState(data.refund_id);
	if (!refund || !sendState) return { status: "missing" as const };
	return runWithOptionalRowClock(
		internalAdapter,
		refund.test_clock_id,
		async () => {
			if (
				refund.status !== RefundStatus.PROCESSING ||
				sendState.send_status !== ProviderRequestStatus.NOT_SENT
			) {
				if (
					refund.status === RefundStatus.PROCESSING &&
					sendState.send_status === ProviderRequestStatus.SENT &&
					sendState.sent_at !== null &&
					refund.provider_reference === null
				) {
					const resolved = await resolveProviderNetwork(
						deps,
						refund.provider,
						data.network,
						refund.test_clock_id,
					);
					const nextStatus = transitionSendState(sendState.send_status, {
						type: "OUTCOME_UNKNOWN",
					});
					if (nextStatus) {
						await internalAdapter.updateRefund(refund.id, {
							send_status: nextStatus,
						});
					}
					if (queues && resolved) {
						const timing = resolved.adapter.describe().timing;
						await scheduleRefundCheckJob(
							queues,
							{
								refund_id: refund.id,
								attempt: 0,
								network: resolved.network.id,
							},
							timing.checksAfterMs[0] ?? timing.checkEveryMs,
						);
					}
					return {
						status: "outcome_unknown" as const,
						refundId: refund.id,
						reference: sendState.reference,
					};
				}
				return {
					status: "skipped" as const,
					sendStatus: sendState.send_status,
				};
			}

			const attempts = await internalAdapter.listPaymentAttemptsForIntent(
				refund.payment_intent_id,
			);
			const latestAttempt = attempts[attempts.length - 1];
			const resolved = await resolveProviderNetwork(
				deps,
				refund.provider,
				data.network ?? latestAttempt?.network,
				refund.test_clock_id,
			);
			if (!resolved) {
				return delayUnresolvableNetwork(
					deps.job,
					deps.token,
					data.network ?? latestAttempt?.network ?? refund.provider,
					context,
				);
			}
			const refundPort = resolved.adapter.refund;
			if (!refundPort) return { status: "unsupported" as const };

			const asset = assetForNetwork(
				resolved.network,
				latestAttempt?.asset_id ?? resolved.network.assets[0]?.id ?? "",
			);
			if (!asset) return { status: "unsupported" as const };

			let settledReceiptTxId = await resolveSettledReceiptIdForRefund(
				internalAdapter,
				refund.payment_intent_id,
				latestAttempt,
			);
			const existingRefundMetadata = rawPayloadSchema.parse(
				refund.provider_metadata,
			);
			const awaitingReceipt = z
				.object({ awaiting_receipt: z.boolean().optional() })
				.safeParse(existingRefundMetadata).data?.awaiting_receipt;
			if (settledReceiptTxId === null) {
				if (
					awaitingReceipt === true &&
					awaitingReceiptSince(refund) !== undefined
				) {
					if (
						isReceiptWaitOver(refund, now()) &&
						(await failRefundReceiptNeverArrived(
							deps,
							refund.id,
							`refund-send:${refund.id}`,
						))
					) {
						return {
							status: "receipt_not_found" as const,
							refundId: refund.id,
						};
					}
					return { status: "awaiting_receipt" as const, refundId: refund.id };
				}
				await internalAdapter.updateRefund(refund.id, {
					provider_metadata: {
						...existingRefundMetadata,
						awaiting_receipt: true,
						[AWAITING_RECEIPT_SINCE]: now().getTime(),
					},
				});
				settledReceiptTxId = await resolveSettledReceiptIdForRefund(
					internalAdapter,
					refund.payment_intent_id,
					latestAttempt,
				);
				if (settledReceiptTxId === null) {
					return { status: "awaiting_receipt" as const, refundId: refund.id };
				}
			}

			const sendTime = now();
			const claimed = await runWithTransaction(
				adapter,
				async () => {
					const locked = await internalAdapter.lockRefund(refund.id);
					const lockedState = await internalAdapter.findRefundSendState(
						refund.id,
					);
					if (
						!locked ||
						!lockedState ||
						locked.status !== RefundStatus.PROCESSING
					) {
						return null;
					}
					const nextStatus = transitionSendState(lockedState.send_status, {
						type: "SEND",
					});
					if (nextStatus === null) return null;
					const {
						awaiting_receipt: wasAwaitingReceipt,
						[AWAITING_RECEIPT_SINCE]: awaitingSince,
						...lockedMetadata
					} = rawPayloadSchema.parse(locked.provider_metadata);
					const sendUpdate: Parameters<InternalAdapter["updateRefund"]>[1] = {
						send_status: nextStatus,
						sent_at: sendTime,
					};
					if (wasAwaitingReceipt !== undefined || awaitingSince !== undefined) {
						sendUpdate.provider_metadata = lockedMetadata;
					}
					await internalAdapter.updateRefund(refund.id, sendUpdate);
					return lockedState;
				},
				{ requireTransaction: true },
			);
			if (!claimed) {
				return {
					status: "skipped" as const,
					sendStatus: sendState.send_status,
				};
			}

			const receipt = settledReceiptTxId;
			const timeoutMs =
				deps.sendTimeoutMs ?? PROVIDER_CALL_SETTINGS.timeoutMs["refund.start"];
			const outcome = await invokeOnceWithSignal(
				timeoutMs,
				(signal) =>
					refundPort.start(
						{
							reference: claimed.reference,
							idempotencyKey: claimed.reference,
							network: resolved.network.id,
							receipt,
							assetId: asset.id,
							amount: toBaseUnits(money(refund.amount, asset.unit), asset),
							payer: latestAttempt?.payer_identifier ?? null,
						},
						signal,
					),
				deps.signal,
			);

			const timing = resolved.adapter.describe().timing;

			if (!outcome.ok || outcome.value.kind === "outcome_unknown") {
				await internalAdapter.updateRefund(refund.id, {
					send_status: transitionProviderRequest(ProviderRequestStatus.SENT, {
						type: "OUTCOME_UNKNOWN",
					}),
				});
				if (queues) {
					await scheduleRefundCheckJob(
						queues,
						{ refund_id: refund.id, attempt: 0, network: resolved.network.id },
						timing.checksAfterMs[0] ?? timing.checkEveryMs,
					);
				}
				return {
					status: "outcome_unknown" as const,
					refundId: refund.id,
					reference: claimed.reference,
				};
			}

			if (outcome.value.kind === "not_sent") {
				await internalAdapter.updateRefund(refund.id, {
					send_status: transitionProviderRequest(ProviderRequestStatus.SENT, {
						type: "RELEASE",
					}),
					sent_at: null,
				});
				throw new Error(`Provider did not send refund ${refund.id}`);
			}

			if (outcome.value.kind === "refused") {
				const lastError = providerResultError(
					context,
					{ provider: refund.provider },
					"refund",
					outcome.value.providerCode,
					now(),
				);
				await atomicStateChange(adapter, internalAdapter, {
					requireTransaction: true,
					execute: async () => {
						const locked = await internalAdapter.lockRefund(refund.id);
						if (!locked) return null;
						return internalAdapter.updateRefundStatusIfCurrent(
							refund.id,
							REFUND_FAILED_SOURCES,
							{
								status: RefundStatus.FAILED,
								send_status: transitionProviderRequest(
									ProviderRequestStatus.SENT,
									{
										type: "ANSWER",
									},
								),
								failed_at: now(),
								last_error: lastError,
							},
						);
					},
					event: (failed) =>
						failed
							? {
									type: EventsEnum.REFUND_FAILED,
									data: { refund: failed, error: lastError },
									object_type: "refund",
									object_id: failed.id,
									api_version: apiVersion,
									request_id: `refund-send:${refund.id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.REFUND_FAILED,
										`${failed.id}:failed`,
									),
								}
							: null,
				});
				return {
					status: "refused" as const,
					refundId: refund.id,
					reference: claimed.reference,
				};
			}

			const refundUpdate: Parameters<InternalAdapter["updateRefund"]>[1] = {
				send_status: transitionProviderRequest(ProviderRequestStatus.SENT, {
					type: "ANSWER",
				}),
			};
			if (outcome.value.providerRefundReference !== null) {
				refundUpdate.provider_reference = outcome.value.providerRefundReference;
			}
			await internalAdapter.updateRefund(refund.id, refundUpdate);
			if (queues && timing.silentQueryAfterMs !== null) {
				await scheduleRefundCheckJob(
					queues,
					{ refund_id: refund.id, attempt: 0, network: resolved.network.id },
					timing.silentQueryAfterMs,
				);
			}
			return {
				status: "started" as const,
				refundId: refund.id,
				reference: claimed.reference,
				providerRefundReference: outcome.value.providerRefundReference,
			};
		},
	);
};

const eventHashOf = (value: string): string =>
	createHash("sha256").update(value).digest("hex");

const handleRecordedRefundCheck = (
	data: RefundCheckJobData,
	refund: RefundResponse,
	deps: NeutralJobDependencies,
) =>
	runWithOptionalRowClock(
		deps.internalAdapter,
		refund.test_clock_id,
		async () => {
			const checked = await checkRecordedRefundTransfer(
				deps.context,
				{
					refundId: refund.id,
					apiVersion: deps.apiVersion,
					requestId: `refund-check:${refund.id}`,
				},
				deps.signal,
			);
			if (checked.status !== "waiting") {
				return {
					status: checked.status,
					refundId: refund.id,
					refundStatus: checked.refund?.status ?? null,
				};
			}
			const attempt = (data.attempt ?? 0) + 1;
			const nextDelayMs = recordedRefundRecheckMs(
				deps.context,
				checked.refund,
				checked.reason,
				attempt,
			);
			const nextData: RefundCheckJobData = {
				refund_id: refund.id,
				attempt,
				network: checked.refund.network ?? undefined,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				refundCheckJobId(refund.id),
				{ type: "refund_check", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await scheduleRefundCheckJob(queues, nextData, delay);
				},
			);
			return {
				status: checked.reason,
				refundId: refund.id,
				refundStatus: checked.refund.status,
				nextDelayMs,
			};
		},
	);

const LIVE_JOB_STATES: ReadonlySet<string> = new Set([
	"waiting",
	"delayed",
	"active",
	"prioritized",
	"waiting-children",
]);

export const requeueRecordedRefundChecks = async (
	deps: Pick<NeutralJobDependencies, "context" | "internalAdapter">,
	queues: InternalQueues,
	limit: number,
): Promise<number> => {
	const checking =
		await deps.internalAdapter.findCheckingRecordedRefunds(limit);
	let requeued = 0;
	for (const refund of checking) {
		const job = await queues.payment.getJob(refundCheckJobId(refund.id));
		if (job && LIVE_JOB_STATES.has(await job.getState())) continue;
		await enqueueRefundCheckJob(
			queues,
			{
				refund_id: refund.id,
				attempt: 0,
				network: refund.network ?? undefined,
			},
			{
				delay: recordedRefundRecheckMs(deps.context, refund, null, 0),
			},
		);
		requeued++;
	}
	return requeued;
};

export const handleRefundCheck = async (
	data: RefundCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const refund = await internalAdapter.findRefundById(data.refund_id);
	if (refund !== null && refund.transfer_status !== null) {
		return handleRecordedRefundCheck(data, refund, deps);
	}
	const sendState = await internalAdapter.findRefundSendState(data.refund_id);
	if (!refund || !sendState) return { status: "missing" as const };
	return runWithOptionalRowClock(
		internalAdapter,
		refund.test_clock_id,
		async () => {
			if (TERMINAL_REFUND_STATUSES.has(refund.status)) {
				return {
					status: "closed" as const,
					refundId: refund.id,
					refundStatus: refund.status,
				};
			}
			const resolved = await resolveProviderNetwork(
				deps,
				refund.provider,
				data.network,
				refund.test_clock_id,
			);
			if (!resolved) {
				return delayUnresolvableNetwork(
					deps.job,
					deps.token,
					data.network ?? refund.provider,
					context,
				);
			}
			const storedEvents =
				sendState.sent_at !== null
					? await loadStoredFacts(internalAdapter, {
							refund_id: refund.id,
							created_gte: sendState.sent_at,
						})
					: refund.provider_reference !== null
						? await loadStoredFacts(internalAdapter, {
								refund_id: refund.id,
								provider_reference: refund.provider_reference,
							})
						: [];
			const calls = context.paymentRegistry.callsFor(resolved.adapter);
			const outcome = await calls.refundQuery(
				{
					reference: sendState.reference,
					network: resolved.network.id,
					providerRefundReference: refund.provider_reference ?? null,
					events: storedEvents,
				},
				deps.signal,
			);

			if (outcome.ok && outcome.value.status === "succeeded") {
				const answeredStatus = transitionSendState(sendState.send_status, {
					type: "ANSWER",
				});
				if (answeredStatus) {
					await internalAdapter.updateRefund(refund.id, {
						send_status: answeredStatus,
					});
				}
				const asset = resolved.network.assets[0];
				const reversedAmount = asset
					? fromBaseUnits(outcome.value.amount, asset).value.amount
					: refund.amount;
				const eventId = `refund-check:${refund.id}:${outcome.value.receipt ?? "succeeded"}`;
				await applyRefundCheckOutcome(
					{
						refundId: refund.id,
						provider: refund.provider,
						account: resolved.network.accounts[0] ?? "default",
						eventId,
						eventPayloadHash: eventHashOf(eventId),
						outcome: "succeeded",
						receipt: outcome.value.receipt,
						amount: reversedAmount,
					},
					context,
					internalAdapter,
					adapter,
					apiVersion,
				);
				return { status: "succeeded" as const, refundId: refund.id };
			}

			if (outcome.ok && outcome.value.status === "failed") {
				const answeredStatus = transitionSendState(sendState.send_status, {
					type: "ANSWER",
				});
				if (answeredStatus) {
					await internalAdapter.updateRefund(refund.id, {
						send_status: answeredStatus,
					});
				}
				const code = outcome.value.providerCode;
				const eventId = `refund-check:${refund.id}:${code}`;
				await applyRefundCheckOutcome(
					{
						refundId: refund.id,
						provider: refund.provider,
						account: resolved.network.accounts[0] ?? "default",
						eventId,
						eventPayloadHash: eventHashOf(eventId),
						outcome: "failed",
						providerCode: code,
					},
					context,
					internalAdapter,
					adapter,
					apiVersion,
				);
				return { status: "failed" as const, refundId: refund.id };
			}

			const step = data.attempt ?? 0;
			const timing = resolved.adapter.describe().timing;
			if (step + 1 >= MAX_CHECK_STEPS) {
				const exhausted = transitionSendState(sendState.send_status, {
					type: "EXHAUST",
				});
				if (exhausted) {
					await internalAdapter.updateRefund(refund.id, {
						send_status: exhausted,
					});
				}
				return { status: "exhausted" as const, refundId: refund.id };
			}

			const nextDelayMs = timing.checksAfterMs[step + 1] ?? timing.checkEveryMs;
			const nextData: RefundCheckJobData = {
				refund_id: refund.id,
				attempt: step + 1,
				network: resolved.network.id,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				refundCheckJobId(refund.id),
				{ type: "refund_check", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await scheduleRefundCheckJob(queues, nextData, delay);
				},
			);
			return {
				status: outcome.ok ? outcome.value.status : "unavailable",
				refundId: refund.id,
				nextDelayMs,
			};
		},
	);
};

export const handlePayoutSend = async (
	data: PayoutSendJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, adapter, internalAdapter, queues, apiVersion } = deps;
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	const sendState = await internalAdapter.findPayoutSendState(data.payout_id);
	if (!payout || !sendState) return { status: "missing" as const };
	return runWithOptionalRowClock(
		internalAdapter,
		payout.test_clock_id,
		async () => {
			if (
				payout.status !== PayoutStatus.PROCESSING ||
				sendState.send_status !== ProviderRequestStatus.NOT_SENT
			) {
				if (
					payout.status === PayoutStatus.PROCESSING &&
					sendState.send_status === ProviderRequestStatus.SENT &&
					sendState.sent_at !== null &&
					payout.conversation_id === null
				) {
					const resolved = await resolveProviderNetwork(
						deps,
						payout.provider,
						data.network,
						payout.test_clock_id,
					);
					const nextStatus = transitionSendState(sendState.send_status, {
						type: "OUTCOME_UNKNOWN",
					});
					if (nextStatus) {
						await internalAdapter.updatePayout(payout.id, {
							send_status: nextStatus,
						});
					}
					if (queues && resolved) {
						const timing = resolved.adapter.describe().timing;
						await schedulePayoutCheckJob(
							queues,
							{
								payout_id: payout.id,
								attempt: 0,
								network: resolved.network.id,
							},
							timing.checksAfterMs[0] ?? timing.checkEveryMs,
						);
					}
					return {
						status: "outcome_unknown" as const,
						payoutId: payout.id,
						reference: sendState.reference,
					};
				}
				return {
					status: "skipped" as const,
					sendStatus: sendState.send_status,
				};
			}

			const resolved = await resolveProviderNetwork(
				deps,
				payout.provider,
				data.network,
				payout.test_clock_id,
			);
			if (!resolved) {
				return delayUnresolvableNetwork(
					deps.job,
					deps.token,
					data.network ?? payout.provider,
					context,
				);
			}
			const payoutPort = resolved.adapter.payout;
			if (!payoutPort) return { status: "unsupported" as const };
			const asset = resolved.network.assets[0];
			if (!asset) return { status: "unsupported" as const };

			const sendTime = now();
			const claimed = await runWithTransaction(
				adapter,
				async () => {
					const locked = await internalAdapter.lockPayout(payout.id);
					const lockedState = await internalAdapter.findPayoutSendState(
						payout.id,
					);
					if (
						!locked ||
						!lockedState ||
						locked.status !== PayoutStatus.PROCESSING
					) {
						return null;
					}
					const nextStatus = transitionSendState(lockedState.send_status, {
						type: "SEND",
					});
					if (nextStatus === null) return null;
					await internalAdapter.updatePayout(payout.id, {
						send_status: nextStatus,
						sent_at: sendTime,
					});
					return lockedState;
				},
				{ requireTransaction: true },
			);
			if (!claimed) {
				return {
					status: "skipped" as const,
					sendStatus: sendState.send_status,
				};
			}

			const timeoutMs =
				deps.sendTimeoutMs ?? PROVIDER_CALL_SETTINGS.timeoutMs["payout.start"];
			const outcome = await invokeOnceWithSignal(
				timeoutMs,
				(signal) =>
					payoutPort.start(
						{
							reference: claimed.reference,
							idempotencyKey: claimed.reference,
							network: resolved.network.id,
							assetId: asset.id,
							amount: toBaseUnits(money(payout.amount, asset.unit), asset),
							recipient: payout.phone_number,
						},
						signal,
					),
				deps.signal,
			);

			const timing = resolved.adapter.describe().timing;

			if (!outcome.ok || outcome.value.kind === "outcome_unknown") {
				await internalAdapter.updatePayout(payout.id, {
					send_status: transitionProviderRequest(ProviderRequestStatus.SENT, {
						type: "OUTCOME_UNKNOWN",
					}),
				});
				if (queues) {
					await schedulePayoutCheckJob(
						queues,
						{ payout_id: payout.id, attempt: 0, network: resolved.network.id },
						timing.checksAfterMs[0] ?? timing.checkEveryMs,
					);
				}
				return {
					status: "outcome_unknown" as const,
					payoutId: payout.id,
					reference: claimed.reference,
				};
			}

			if (outcome.value.kind === "not_sent") {
				await internalAdapter.updatePayout(payout.id, {
					send_status: transitionProviderRequest(ProviderRequestStatus.SENT, {
						type: "RELEASE",
					}),
					sent_at: null,
				});
				throw new Error(`Provider did not send payout ${payout.id}`);
			}

			if (outcome.value.kind === "refused") {
				const lastError = providerResultError(
					context,
					{ provider: payout.provider },
					"payout",
					outcome.value.providerCode,
					now(),
				);
				let balanceEvent: EventResponse | null = null;
				const change = await atomicStateChange(adapter, internalAdapter, {
					requireTransaction: true,
					execute: async () => {
						balanceEvent = null;
						await internalAdapter.lockCustomer(payout.customer_id);
						const locked = await internalAdapter.lockPayout(payout.id);
						if (!locked) return null;
						const failed = await internalAdapter.updatePayoutStatusIfCurrent(
							payout.id,
							PAYOUT_FAILED_SOURCES,
							{
								status: PayoutStatus.FAILED,
								send_status: transitionProviderRequest(
									ProviderRequestStatus.SENT,
									{
										type: "ANSWER",
									},
								),
								failed_at: now(),
								last_error: lastError,
							},
						);
						if (failed) {
							balanceEvent = await returnPayoutBalance(
								internalAdapter,
								adapter,
								failed,
								{ apiVersion, requestId: `payout-send:${payout.id}` },
							);
						}
						return failed;
					},
					event: (failed) =>
						failed
							? {
									type: EventsEnum.PAYOUT_FAILED,
									data: { payout: failed, error: lastError },
									object_type: "payout",
									object_id: failed.id,
									api_version: apiVersion,
									request_id: `payout-send:${payout.id}`,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYOUT_FAILED,
										payout.id,
									),
								}
							: null,
				});
				await runCustomerBalanceEffects(context, { event: balanceEvent });
				if (change.result) {
					await emitPayoutLifecycle(
						context,
						internalAdapter,
						{ result: change.result, event: change.event },
						{
							scope: "payout.failed",
							runtimeType: "payout.failed",
							action: "failed",
							objectId: payout.id,
							outcome: "failed",
							error: {
								name: "ProviderError",
								message: lastError.message,
								code: lastError.code,
								statusCode: 402,
							},
						},
					);
				}
				return {
					status: "refused" as const,
					payoutId: payout.id,
					reference: claimed.reference,
				};
			}

			const payoutUpdate: Parameters<InternalAdapter["updatePayout"]>[1] = {
				send_status: transitionProviderRequest(ProviderRequestStatus.SENT, {
					type: "ANSWER",
				}),
			};
			if (outcome.value.providerPayoutReference !== null) {
				payoutUpdate.conversation_id = outcome.value.providerPayoutReference;
			}
			await internalAdapter.updatePayout(payout.id, payoutUpdate);
			if (queues && timing.silentQueryAfterMs !== null) {
				await schedulePayoutCheckJob(
					queues,
					{ payout_id: payout.id, attempt: 0, network: resolved.network.id },
					timing.silentQueryAfterMs,
				);
			}
			return {
				status: "started" as const,
				payoutId: payout.id,
				reference: claimed.reference,
				providerPayoutReference: outcome.value.providerPayoutReference,
			};
		},
	);
};

export const handlePayoutCheck = async (
	data: PayoutCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	const sendState = await internalAdapter.findPayoutSendState(data.payout_id);
	if (!payout || !sendState) return { status: "missing" as const };
	return runWithOptionalRowClock(
		internalAdapter,
		payout.test_clock_id,
		async () => {
			if (TERMINAL_PAYOUT_STATUSES.has(payout.status)) {
				return {
					status: "closed" as const,
					payoutId: payout.id,
					payoutStatus: payout.status,
				};
			}
			const resolved = await resolveProviderNetwork(
				deps,
				payout.provider,
				data.network,
				payout.test_clock_id,
			);
			if (!resolved) {
				return delayUnresolvableNetwork(
					deps.job,
					deps.token,
					data.network ?? payout.provider,
					context,
				);
			}
			const storedEvents = await loadStoredFacts(internalAdapter, {
				provider_reference: sendState.reference,
			});
			const calls = context.paymentRegistry.callsFor(resolved.adapter);
			const outcome = await calls.payoutQuery(
				{
					reference: sendState.reference,
					network: resolved.network.id,
					providerPayoutReference: payout.conversation_id ?? null,
					events: storedEvents,
				},
				deps.signal,
			);

			if (outcome.ok && outcome.value.status === "succeeded") {
				const answeredStatus = transitionSendState(sendState.send_status, {
					type: "ANSWER",
				});
				if (answeredStatus) {
					await internalAdapter.updatePayout(payout.id, {
						send_status: answeredStatus,
					});
				}
				const asset = resolved.network.assets[0];
				const paidAmount = asset
					? fromBaseUnits(outcome.value.amount, asset).value.amount
					: payout.amount;
				const eventId = `payout-check:${payout.id}:${outcome.value.receipt ?? "succeeded"}`;
				await applyPayoutCheckOutcome(
					{
						payoutId: payout.id,
						provider: payout.provider,
						account: resolved.network.accounts[0] ?? "default",
						eventId,
						eventPayloadHash: eventHashOf(eventId),
						outcome: "succeeded",
						receipt: outcome.value.receipt,
						amount: paidAmount,
					},
					context,
					internalAdapter,
					adapter,
					apiVersion,
				);
				return { status: "succeeded" as const, payoutId: payout.id };
			}

			if (outcome.ok && outcome.value.status === "failed") {
				const answeredStatus = transitionSendState(sendState.send_status, {
					type: "ANSWER",
				});
				if (answeredStatus) {
					await internalAdapter.updatePayout(payout.id, {
						send_status: answeredStatus,
					});
				}
				const code = outcome.value.providerCode;
				const eventId = `payout-check:${payout.id}:${code}`;
				await applyPayoutCheckOutcome(
					{
						payoutId: payout.id,
						provider: payout.provider,
						account: resolved.network.accounts[0] ?? "default",
						eventId,
						eventPayloadHash: eventHashOf(eventId),
						outcome: "failed",
						providerCode: code,
					},
					context,
					internalAdapter,
					adapter,
					apiVersion,
				);
				return { status: "failed" as const, payoutId: payout.id };
			}

			const step = data.attempt ?? 0;
			const timing = resolved.adapter.describe().timing;
			if (step + 1 >= MAX_CHECK_STEPS) {
				const exhausted = transitionSendState(sendState.send_status, {
					type: "EXHAUST",
				});
				if (exhausted) {
					await internalAdapter.updatePayout(payout.id, {
						send_status: exhausted,
					});
				}
				return { status: "exhausted" as const, payoutId: payout.id };
			}

			const nextDelayMs = timing.checksAfterMs[step + 1] ?? timing.checkEveryMs;
			const nextData: PayoutCheckJobData = {
				payout_id: payout.id,
				attempt: step + 1,
				network: resolved.network.id,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				payoutCheckJobId(payout.id),
				{ type: "payout_check", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await schedulePayoutCheckJob(queues, nextData, delay);
				},
			);
			return {
				status: outcome.ok ? outcome.value.status : "unavailable",
				payoutId: payout.id,
				nextDelayMs,
			};
		},
	);
};

export const handleAttemptSweep = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit = 100,
) => {
	const currentTime = now();
	const due = await internalAdapter.findDueLivePaymentAttempts(
		currentTime,
		limit,
	);
	let enqueued = 0;
	for (const attempt of due) {
		const intent = await internalAdapter.findPaymentIntentById(
			attempt.payment_intent_id,
		);
		if (intent?.test_clock_id) continue;
		await enqueueAttemptCheckJob(queues, {
			attempt_id: attempt.id,
			network: attempt.network,
		});
		enqueued += 1;
	}
	const freedKeys =
		await internalAdapter.freeExpiredQuarantinedMatchKeys(currentTime);
	return { due: due.length, enqueued, freedKeys };
};
