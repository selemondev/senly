import { createHash } from "node:crypto";

import { ApiError } from "@senly/errors";
import { createWorkerLog } from "@senly/logger";
import {
	canTransitionProviderRequest,
	type ProviderRequestStatus,
	transitionProviderRequest,
	x402PaymentLifecycle,
} from "@senly/machines";
import { amountMatchKey, authorizationMatchKey } from "@senly/provider";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
	parseCurrency,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import * as z from "zod";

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
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { runInvoicePaymentEffects } from "@/core/invoices/settle-invoice";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import {
	isLivePaymentAttempt,
	remainderNextAction,
	settleUnsolicitedAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import {
	attemptHoldUntil,
	failAttemptAndIntent,
	isUnsentPrompt,
	rawPayloadSchema,
} from "@/core/payments/attempts/fail-attempt";
import {
	allocateReservationOffset,
	remainingStepAmount,
	summarizeGroupOffsets,
} from "@/core/payments/attempts/offset-allocator";
import { retireUnconfirmedSubscriptionPrompt } from "@/core/payments/attempts/send-attempt";
export {
	failAttemptAndIntent,
	rawPayloadSchema,
} from "@/core/payments/attempts/fail-attempt";
import { movePaymentAttempt } from "@/core/payments/attempts/status";
import { matchKeyQuarantineMs } from "@/core/payments/attempts/windows";
import { ClockPrompt } from "@/core/payments/clock-prompt";
import {
	checkCharge,
	isConfiguredCharge,
	sealCharge,
	prepareChargeDispatch,
	chargeFailure,
} from "@/core/payments/configured-charge";
import { ConfiguredPrompt } from "@/core/payments/configured-prompt";
import {
	type PaymentProviderAdapter,
	type ProviderAsset,
	type ProviderNetwork,
	type StoredFacts,
} from "@/core/payments/contract";
import { BALANCE_FUNDING_SUCCEEDABLE_STATUSES } from "@/core/payments/credit-payment-receipt";
import {
	bookDuplicateSuccess,
	runDuplicateSuccessEffects,
} from "@/core/payments/duplicate-success";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import {
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import {
	CURSOR_EXPIRY_LAG_MS,
	NETWORK_CHECK_UNHEALTHY_EVERY_MS,
} from "@/core/payments/observe/thresholds";
import { phoneNumberOfPayer } from "@/core/payments/payer-identifier";
import type { NetworkOwner } from "@/core/payments/payment-method-router";
import {
	paymentErrorForOwner,
	storedErrorForOwner,
	providerResultError,
} from "@/core/payments/provider-errors";
import { recordReceiptAllocation } from "@/core/payments/receipt-allocations";
import { restoreReceiptRechecks } from "@/core/payments/receipt-rechecks";
import {
	findOutstandingRelocatedTransferConflict,
	lockReceiptWithTransactionSiblings,
} from "@/core/payments/relocated-transfer";
import {
	assertConfirmedSettleCheck,
	foldSettleChecks,
	UNAVAILABLE_CHECK_RETRY_MS,
} from "@/core/payments/settle-check";
import {
	lockReceiptPaymentOwners,
	settleReceipt,
} from "@/core/payments/settle-receipt";
import { X402_CHECK_TIMEOUT_MS } from "@/core/payments/x402/network-health";
import { isRemovedX402Payer } from "@/core/payments/x402/payment-keys";
import {
	voidX402Payment,
	X402_MAX_VALIDITY_MS,
} from "@/core/payments/x402/protect";
import { catalogProviderOrUndefined } from "@/core/providers/catalog";
import type { EventResponse, PaymentIntentResponse } from "@/core/schemas";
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
	PaymentJobData,
	ReceiptVerifyJobData,
} from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import type { ApiVersion } from "@/core/utils/version";

import { delayedError, unrecoverableError } from "../bullmq";
import { UNRESOLVABLE_NETWORK_DELAY_MS } from "../constant";
import {
	attemptCheckJobId,
	enqueueAttemptCheckJob,
	scheduleAttemptCheckJob,
	scheduleAttemptExpireJob,
	scheduleReceiptRecheckJob,
} from "../queues/jobs";
type LatePromptCheck =
	| { outcome: "settled" | "unpaid" | "unresolved" | "booked" }
	| { outcome: "rechecking"; delayMs: number };
import { PAYMENT_SUCCEEDED_SOURCES } from "./shared";

export const isLateSettleableAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
): boolean => attempt.status === "FAILED" || attempt.status === "SUPERSEDED";

export const MAX_CHECK_STEPS = 24;

export const heldReceiptIdsSchema = z
	.looseObject({
		held_receipt_ids: z.array(z.string().min(1)).catch([]),
	})
	.catch({ held_receipt_ids: [] });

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
			const rawReceiptId = stripPrefix(receipt.id);
			const { receipt: lockedRow, siblings } =
				await lockReceiptWithTransactionSiblings(
					adapter,
					rawReceiptId,
					context.paymentRegistry,
				);
			if (
				!lockedRow ||
				lockedRow.status !== "HELD" ||
				lockedRow.payment_intent_id !== null
			) {
				return null;
			}
			const relocatedConflict = await findOutstandingRelocatedTransferConflict(
				adapter,
				lockedRow,
				{
					paymentRegistry: context.paymentRegistry,
					lockedSiblings: siblings,
				},
			);
			if (relocatedConflict) {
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
					provider: catalogProviderOrUndefined(
						lockedRow.provider,
						deps.context.paymentRegistry?.catalog,
					),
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
					account: lockedRow.account,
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

export const onTestClock = () => currentClock().testClockId !== null;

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

export const rescheduleActiveOrEnqueue = async (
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

export const runWithOptionalRowClock = async <T>(
	internalAdapter: InternalAdapter,
	testClockId: string | null | undefined,
	fn: () => Promise<T>,
): Promise<T> => {
	const active = currentClock().testClockId;
	if (
		active &&
		(!testClockId || stripPrefix(active) !== stripPrefix(testClockId))
	)
		throw new Error("Payment belongs to a different clock.");
	if (!testClockId) return fn();
	const clock = await resolveRowClock(internalAdapter, testClockId);
	if (
		!clock.testClockId ||
		stripPrefix(clock.testClockId) !== stripPrefix(testClockId)
	)
		throw new Error("Payment test clock is unavailable.");
	return runWithClock(clock, fn);
};

const ownerFromAdapter = (
	adapter: PaymentProviderAdapter,
	preferredNetwork?: string | null,
): NetworkOwner | null => {
	const networks = adapter.describe().networks;
	const network = preferredNetwork
		? networks.find((candidate) => candidate.id === preferredNetwork)
		: networks[0];
	return network ? { adapter, network } : null;
};

export const resolveNetworkOrDelay = async (
	deps: Pick<
		NeutralJobDependencies,
		"context" | "job" | "token" | "adapterFor"
	>,
	network: string | null | undefined,
	provider?: string | null,
	testClockId?: string | null,
): Promise<NetworkOwner> => {
	const owner = provider
		? await resolveProviderNetwork(deps, provider, network, testClockId)
		: network
			? deps.context.paymentRegistry
					.router()
					.byNetwork(network, { testClock: !!testClockId })
			: null;
	if (owner) return owner;
	return delayUnresolvableNetwork(
		deps.job,
		deps.token,
		network ?? "unknown",
		deps.context,
	);
};

export const resolveProviderNetwork = async (
	deps: Pick<NeutralJobDependencies, "context" | "adapterFor">,
	provider: string,
	preferredNetwork?: string | null,
	testClockId?: string | null,
): Promise<NetworkOwner | null> => {
	if (testClockId) {
		const registry = deps.context.paymentRegistry;
		const adapter = deps.adapterFor
			? await deps.adapterFor(provider, testClockId)
			: registry.has(provider, testClockId)
				? registry.adapter(provider, testClockId)
				: null;
		if (
			!adapter ||
			adapter.id !== provider ||
			adapter instanceof ConfiguredPrompt
		)
			return null;
		const owner = ownerFromAdapter(adapter, preferredNetwork);
		return preferredNetwork && owner?.network.id !== preferredNetwork
			? null
			: owner;
	}
	const router = deps.context.paymentRegistry.router();
	if (preferredNetwork) {
		const byNet = router.byNetwork(preferredNetwork);
		return byNet?.adapter.id === provider ? byNet : null;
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

export const loadStoredFacts = async (
	internalAdapter: InternalAdapter,
	where: Parameters<InternalAdapter["listProviderCallbackFacts"]>[0],
): Promise<StoredFacts[]> => {
	if (!internalAdapter.listProviderCallbackFacts) return [];
	return internalAdapter.listProviderCallbackFacts(where);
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
				const paymentError = storedErrorForOwner(
					context.paymentRegistry,
					{ provider: attempt.provider, network: attempt.network },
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

export const assetForNetwork = (
	network: ProviderNetwork,
	assetId: string,
): ProviderAsset | null =>
	network.assets.find((asset) => asset.id === assetId) ??
	network.assets[0] ??
	null;

const rawTransactionSchema = z
	.looseObject({
		transaction: z.string().optional().catch(undefined),
	})
	.catch({});

export const extractTransactionId = (raw: unknown): string | null => {
	const value = rawTransactionSchema.parse(raw).transaction?.trim();
	return value ? value : null;
};

export const settledAttemptRaw = (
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

export const compactTimestamp = (date: Date): string =>
	date
		.toISOString()
		.replace(/[-:T.Z]/g, "")
		.slice(0, 14);

export const receiptPayerFields = (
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

export const finishSettledPayment = async (
	deps: NeutralJobDependencies,
	owner: NetworkOwner,
	intent: PaymentIntentResponse,
	account: string,
	requestId: string,
	receiptIds?: readonly string[],
) => {
	const { context, internalAdapter, adapter, apiVersion } = deps;
	await settleCheckoutForCheckoutIntent(
		context,
		internalAdapter,
		adapter,
		intent,
		{
			apiVersion,
			requestId,
			providerAccountId: account,
			provider: owner.adapter.id,
			refundMode: owner.adapter.describe().refunds,
		},
	);
	const queues = deps.queues ?? context.internalQueues;
	if (owner.network.flow !== "PAYER_TRANSFER" || !queues) return;
	if (!receiptIds?.length) {
		await restoreReceiptRechecks(adapter, queues, intent.id, owner.network.id);
		return;
	}
	for (const id of receiptIds) {
		await scheduleReceiptRecheckJob(queues, {
			receipt_id: id,
			network: owner.network.id,
		});
	}
};

const settleAttemptSuccess = async (
	deps: NeutralJobDependencies,
	attempt: PaymentAttemptRecord,
	owner: NetworkOwner,
	input: {
		intent: PaymentIntentResponse | null;
		receiptCode: string | null;
		transaction?: string | null;
		amountBaseUnits: bigint;
		payer: string | null;
		currentTime: Date;
		requestId: string;
	},
): Promise<{ settled: boolean; receiptId: string | null }> => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const asset = owner.network.assets.find(
		(candidate) => candidate.id === attempt.asset_id,
	);
	if (
		!asset ||
		asset.unit !== attempt.currency ||
		asset.unit !== attempt.asset_unit ||
		(input.intent && input.intent.currency !== asset.unit)
	) {
		throw new Error("Payment asset does not match the attempted currency.");
	}
	const minorAmount = fromBaseUnits(input.amountBaseUnits, asset).value.amount;
	const currency = parseCurrency(asset.unit);

	let receiptId: string | null = attempt.receipt_id;
	let duplicateReceipt: PaymentReceiptRecord | null = null;
	let retrySucceededIntent: PaymentIntentResponse | null = null;
	const change = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			receiptId = attempt.receipt_id;
			duplicateReceipt = null;
			retrySucceededIntent = null;
			const existingReceipt = input.receiptCode
				? await internalAdapter.lockPaymentReceiptByProviderTransactionId(
						attempt.provider,
						attempt.network,
						input.receiptCode,
					)
				: null;
			if (
				existingReceipt?.payment_intent_id &&
				stripPrefix(existingReceipt.payment_intent_id) !==
					stripPrefix(attempt.payment_intent_id)
			)
				return null;
			await lockReceiptPaymentOwners(internalAdapter, input.intent);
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

			if (
				target.provider !== owner.adapter.id ||
				target.network !== owner.network.id ||
				target.asset_id !== asset.id ||
				target.currency !== currency ||
				target.asset_unit !== currency ||
				(existingIntent &&
					(existingIntent.currency !== currency ||
						(existingIntent.test_clock_id ?? null) !==
							(input.intent?.test_clock_id ?? null)))
			) {
				throw new Error("Payment details changed before settlement.");
			}

			if (existingIntent?.status === PaymentIntentStatus.SUCCEEDED) {
				if (input.receiptCode) {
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
					} else {
						const created = await internalAdapter.createPaymentReceipt({
							simulated: onTestClock(),
							provider: attempt.provider,
							network: attempt.network,
							asset_id: attempt.asset_id,
							asset_amount: input.amountBaseUnits.toString(),
							provider_transaction_id: input.receiptCode,
							payment_reference: attempt.reference ?? attempt.payment_intent_id,
							amount: minorAmount,
							currency,
							provider_transaction_time: compactTimestamp(input.currentTime),
							occurred_at: Math.floor(input.currentTime.getTime() / 1000),
							account: attempt.account,
							...receiptPayerFields(
								owner.network,
								input.payer ?? attempt.payer_identifier,
							),
							payer_is_masked: false,
							raw: input.transaction ? { transaction: input.transaction } : {},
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
				if (existingReceipt) {
					receiptId = existingReceipt.id;
					if (existingReceipt.payment_intent_id === null) {
						await internalAdapter.updatePaymentReceipt(existingReceipt.id, {
							payment_intent_id: attempt.payment_intent_id,
							settled_at: input.currentTime,
						});
					}
				} else {
					const created = await internalAdapter.createPaymentReceipt({
						simulated: onTestClock(),
						provider: attempt.provider,
						network: attempt.network,
						asset_id: attempt.asset_id,
						asset_amount: input.amountBaseUnits.toString(),
						provider_transaction_id: input.receiptCode,
						payment_reference: attempt.reference ?? attempt.payment_intent_id,
						amount: minorAmount,
						currency,
						provider_transaction_time: compactTimestamp(input.currentTime),
						occurred_at: Math.floor(input.currentTime.getTime() / 1000),
						account: attempt.account,
						...receiptPayerFields(
							owner.network,
							input.payer ?? attempt.payer_identifier,
						),
						payer_is_masked: false,
						payment_intent_id: attempt.payment_intent_id,
						raw: input.transaction ? { transaction: input.transaction } : {},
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
					asset_amount_received: input.amountBaseUnits,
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
			await internalAdapter.addPaymentIntentAmountReceived(
				attempt.payment_intent_id,
				minorAmount,
			);
			const paid = await internalAdapter.updatePaymentIntentStatusIfCurrent(
				attempt.payment_intent_id,
				PAYMENT_SUCCEEDED_SOURCES,
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: input.currentTime,
				},
			);
			if (!paid)
				throw new Error("Payment changed while settling the verified receipt.");
			return paid;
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
		afterEvent: async ({ result }) => {
			if (!result || !context.version || !context.options) return null;
			const check = foldSettleChecks([
				{ source: "query", outcome: "confirmed" },
			]);
			assertConfirmedSettleCheck(check);
			return settleReceipt(context, {
				check,
				paymentIntent: result,
				captured: true,
				requestId: input.requestId,
				receiptId,
				attemptId: attempt.id,
			});
		},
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

	const settled = change.result ?? retrySucceededIntent;
	if (settled && context.version && context.options) {
		await runInvoicePaymentEffects(
			context,
			change.afterEvent ?? null,
			attempt.account,
		);
		await finishSettledPayment(
			deps,
			owner,
			settled,
			attempt.account,
			input.requestId,
			change.result && receiptId ? [receiptId] : undefined,
		);
	}

	return { settled: change.result !== null, receiptId };
};

export const handleAttemptSend = async (
	data: AttemptSendJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, adapter, internalAdapter, queues } = deps;
	const existing = await internalAdapter.findPaymentAttempt(data.attempt_id);
	if (!existing) return { status: "missing" as const };
	if (isConfiguredCharge(existing))
		return { status: "already_sent" as const, attemptStatus: existing.status };
	const intent = await internalAdapter.findPaymentIntentById(
		existing.payment_intent_id,
	);
	if (!intent) return { status: "missing" as const };
	const testClockId = intent?.test_clock_id ?? null;
	if (testClockId && !context.options.testClocks && isUnsentPrompt(existing)) {
		return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
			const error = paymentErrorForOwner(
				context.paymentRegistry,
				existing,
				"test_clocks_disabled",
				now(),
			);
			const failed = await failAttemptAndIntent(
				deps,
				existing,
				error,
				`attempt-send:${existing.id}`,
				{ onlyUnsent: true },
			);
			if (failed.attempt?.status === "FAILED")
				throw unrecoverableError(error.message);
			return {
				status: "already_sent" as const,
				attemptStatus: failed.attempt?.status,
			};
		});
	}
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		if (
			testClockId &&
			existing.status === "PENDING" &&
			existing.provider_reference &&
			existing.flow === "PUSH_PROMPT"
		) {
			const owner = await resolveNetworkOrDelay(
				deps,
				existing.network,
				existing.provider,
				testClockId,
			);
			if (owner.adapter instanceof ClockPrompt)
				await handleAttemptCheck(
					{ attempt_id: existing.id, network: existing.network },
					deps,
				);
		}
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

		if (
			existing.flow === "PUSH_PROMPT" &&
			(!data.explicit_confirmation || existing.dunning_attempt != null) &&
			intent &&
			(await retireUnconfirmedSubscriptionPrompt(
				deps,
				internalAdapter,
				intent,
				existing.id,
			))
		)
			return { status: "confirmation_required" as const };
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? existing.network,
			existing.provider,
			testClockId,
		);
		const simulator =
			owner.adapter instanceof ClockPrompt ? owner.adapter : null;
		if (owner.network.id !== existing.network)
			throw new Error("The job network does not match the payment attempt.");
		const sendFn = owner.adapter.collect?.send;
		const prompt =
			owner.adapter instanceof ConfiguredPrompt ? owner.adapter : null;
		if (!prompt && !sendFn) return { status: "unsupported" as const };
		if (prompt && (testClockId || owner.network.id !== existing.network))
			throw new Error("This prompt does not match the payment attempt.");
		const plan = await prompt?.prepare(existing, deps.signal);
		if (plan && plan.type !== "ready") {
			const error = chargeFailure(
				context,
				existing,
				plan.type === "refused" ? plan.error : undefined,
			);
			await failAttemptAndIntent(
				deps,
				existing,
				error,
				`attempt-send:${existing.id}`,
			);
			return { status: "refused" as const, attemptId: existing.id };
		}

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
					current.sent_at !== null ||
					((plan || simulator) &&
						(current.payer_removed_at !== null ||
							current.payer_identifier !== existing.payer_identifier))
				) {
					return null;
				}
				if (simulator) {
					const providerReference = await simulator.issue(
						current,
						owner.network.id,
						sendTime,
						deps.signal,
					);
					return movePaymentAttempt(
						{ adapter, internalAdapter },
						current,
						{ type: "ISSUE" },
						{
							sent_at: sendTime,
							next_check_at: initialNextCheckAt,
							provider_reference: providerReference,
						},
					);
				}
				const updated =
					await internalAdapter.updatePaymentAttemptStatusIfCurrent(
						current.id,
						["STARTED"],
						{
							status: "STARTED",
							sent_at: sendTime,
							next_check_at: initialNextCheckAt,
							...(plan && {
								raw: {
									...rawPayloadSchema.parse(current.raw),
									...sealCharge(context, {
										charge: plan.attempt,
										label: plan.label,
										intentId: current.payment_intent_id,
										sessionId: null,
										network: current.network,
									}),
								},
							}),
						},
					);
				if (!plan || !updated) return updated;
				return {
					dispatch: await prepareChargeDispatch(context, updated, deps.signal),
				};
			},
			{ requireTransaction: true },
		);
		if (!claimed) {
			return {
				status: "already_sent" as const,
				attemptStatus: existing.status,
			};
		}

		if ("dispatch" in claimed) {
			const { attempt: sent, outcome } = await claimed.dispatch();
			if (queues && sent.next_check_at && !sent.receipt_id)
				await scheduleAttemptCheckJob(
					queues,
					{ attempt_id: sent.id, attempt: 0, network: sent.network },
					firstCheckMs,
				);
			return {
				status: outcome === "not_sent" ? ("refused" as const) : outcome,
				attemptId: sent.id,
				providerReference: sent.provider_reference,
			};
		}
		if (simulator) {
			await handleAttemptCheck(
				{ attempt_id: claimed.id, network: claimed.network },
				deps,
			);
			return {
				status: "started" as const,
				attemptId: claimed.id,
				providerReference: claimed.provider_reference,
			};
		}
		if (!sendFn) return { status: "unsupported" as const };
		const attemptReference = claimed.reference ?? claimed.id;
		const timeoutMs =
			deps.sendTimeoutMs ?? PROVIDER_CALL_SETTINGS.timeoutMs["collect.send"];
		const outcome = await invokeOnceWithSignal(
			timeoutMs,
			(signal) =>
				sendFn(
					{
						paymentIntentId: claimed.payment_intent_id,
						reference: attemptReference,
						idempotencyKey: attemptReference,
						network: claimed.network,
						assetId: claimed.asset_id,
						payer: claimed.payer_identifier ?? "",
						amount: claimed.asset_amount,
						now: realClock.now(),
					},
					signal,
				),
			deps.signal,
		);

		if (!outcome.ok || outcome.value.type === "outcome_unknown") {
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

		if (outcome.value.type === "not_sent") {
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				claimed.id,
				["STARTED"],
				{ status: "STARTED", sent_at: null, next_check_at: null },
			);
			throw new Error(`Provider did not send attempt ${claimed.id}`);
		}

		if (outcome.value.type === "refused") {
			const paymentError = providerResultError(
				context,
				{ provider: claimed.provider, network: claimed.network },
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
			const existingRaw = claimed.raw ?? {};
			issuePatch.raw = {
				...existingRaw,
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
	const intent = found
		? await internalAdapter.findPaymentIntentById(found.payment_intent_id)
		: null;
	if (found && !intent) return { status: "missing" as const };
	const testClockId = intent?.test_clock_id ?? null;
	if (found && isConfiguredCharge(found)) {
		if (testClockId || onTestClock())
			throw new Error("A test clock cannot check an external charge.");
		await checkCharge(context, found, deps.signal);
		return { status: "checked" as const };
	}
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		if (found && data.network && data.network !== found.network)
			throw new Error("The job network does not match the payment attempt.");
		if (
			found &&
			data.provider_reference &&
			testClockId &&
			found.flow === "PUSH_PROMPT" &&
			data.provider_reference !== found.provider_reference
		)
			throw new Error("A simulated prompt cannot import a provider reference.");
		const attempt =
			found && data.provider_reference
				? await saveCarriedReference(deps, found, data.provider_reference)
				: found;
		const isLateCheck =
			attempt !== null &&
			!isLivePaymentAttempt(attempt) &&
			isLateSettleableAttempt(attempt) &&
			attempt.provider_reference !== null;
		const alreadyPaid =
			attempt?.status === "SUCCEEDED" || attempt?.status === "SUCCEEDED_LATE";
		if (
			!attempt ||
			(!isLivePaymentAttempt(attempt) && !isLateCheck && !alreadyPaid)
		) {
			return {
				status: "closed" as const,
				attemptStatus: attempt?.status ?? null,
			};
		}
		if (alreadyPaid) {
			if (
				intent?.status === PaymentIntentStatus.SUCCEEDED &&
				(intent.metadata?.checkout_session_id ||
					(attempt.flow === "PAYER_TRANSFER" &&
						(deps.queues ?? context.internalQueues)))
			) {
				const owner = await resolveNetworkOrDelay(
					deps,
					attempt.network,
					attempt.provider,
					testClockId,
				);
				await finishSettledPayment(
					deps,
					owner,
					intent,
					attempt.account,
					`attempt-check:${attempt.id}`,
				);
			}
			return { status: "closed" as const, attemptStatus: attempt.status };
		}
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
						{ provider: attempt.provider, network: attempt.network },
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
				providerFacts: attempt.raw,
				events: storedEvents,
				now: currentTime,
			},
			deps.signal,
		);

		if (owner.adapter instanceof ClockPrompt) {
			if (!result.ok || result.value.status === "not_found")
				throw new Error("Could not read the simulated payment outcome.");
			if (result.value.status === "pending")
				return { status: "pending" as const, attemptId: attempt.id };
		}
		if (result.ok && result.value.status === "failed") {
			if (isLateCheck) {
				return {
					status: "closed" as const,
					attemptStatus: attempt.status,
				};
			}
			const paymentError = providerResultError(
				context,
				{ provider: attempt.provider, network: attempt.network },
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

		if (
			result.ok &&
			result.value.status === "confirmed_without_receipt" &&
			attempt.flow === "PUSH_PROMPT"
		) {
			return { status: "awaiting_receipt" as const, attemptId: attempt.id };
		}

		if (result.ok && result.value.status === "succeeded") {
			const settled = await settleAttemptSuccess(deps, attempt, owner, {
				intent,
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
			const errorCode = hasHeld ? "invalid_amount" : "transaction_expired";
			const paymentError = paymentErrorForOwner(
				context.paymentRegistry,
				{ provider: attempt.provider, network: attempt.network },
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
		await internalAdapter.releasePaymentAttemptMatchKeys(attempt.id, {
			released_at: currentTime,
			quarantine_until: quarantineUntil,
		});
		if (creditFailure) throw creditFailure.error;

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
				const remainderStepAmount = remainingStepAmount(
					lockedAttempt,
					asset.step,
				);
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
				const updatedNextAction = remainderNextAction(
					lockedAttempt,
					remainderAmount,
					owner.adapter.collect,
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

export const transitionSendState = (
	current: ProviderRequestStatus,
	event: {
		type: "SEND" | "ANSWER" | "OUTCOME_UNKNOWN" | "RELEASE" | "EXHAUST";
	},
): ProviderRequestStatus | null =>
	canTransitionProviderRequest(current, event)
		? transitionProviderRequest(current, event)
		: null;

export const eventHashOf = (value: string): string =>
	createHash("sha256").update(value).digest("hex");

export const handleAttemptSweep = async (
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	limit = 100,
) => {
	const currentTime = now();
	const due = await internalAdapter.findDuePaymentAttemptChecks(
		currentTime,
		limit,
	);
	for (const attempt of due) {
		await enqueueAttemptCheckJob(queues, {
			attempt_id: attempt.id,
			network: attempt.network,
		});
	}
	const freedKeys =
		await internalAdapter.freeExpiredQuarantinedMatchKeys(currentTime);
	return { due: due.length, enqueued: due.length, freedKeys };
};
