import {
	ProviderRequestStatus,
	transitionProviderRequest,
} from "@senly/machines";
import { EventsEnum, money, RefundStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { fromBaseUnits, toBaseUnits } from "@/core/payments/asset-amount";
import {
	paymentErrorForOwner,
	providerResultError,
} from "@/core/payments/provider-errors";
import {
	AWAITING_RECEIPT_SINCE,
	awaitingReceiptSince,
	canTransitionRefundReversalState,
	changeReversalUnderLock,
	isAwaitingReceipt,
	isReceiptWaitOver,
	isReversalFailureUnconfirmed,
	recordUnknownReversal,
	releaseReversalMetadata,
	reversalRequestMetadata,
	reversalSendState,
} from "@/core/payments/refund-reversal-claim";
import {
	checkRecordedRefundTransfer,
	recordedRefundRecheckMs,
} from "@/core/payments/refund-transfer-check";
import type { RefundResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
} from "@/core/types/context";
import type {
	InternalQueues,
	RefundCheckJobData,
	RefundSendJobData,
} from "@/core/types/queues.interface";

import {
	enqueueRefundCheckJob,
	refundCheckJobId,
	scheduleRefundCheckJob,
} from "../queues/jobs";
import {
	MAX_CHECK_STEPS,
	type NeutralJobDependencies,
	assetForNetwork,
	delayUnresolvableNetwork,
	eventHashOf,
	invokeOnceWithSignal,
	loadStoredFacts,
	rawPayloadSchema,
	rescheduleActiveOrEnqueue,
	resolveProviderNetwork,
	runWithOptionalRowClock,
	transitionSendState,
} from "./neutral-payment-jobs";
import { applyRefundCheckOutcome } from "./refunds";
import { REFUND_FAILED_SOURCES } from "./shared";

const TERMINAL_REFUND_STATUSES: ReadonlySet<RefundStatus> = new Set([
	RefundStatus.SUCCEEDED,
	RefundStatus.FAILED,
	RefundStatus.CANCELED,
]);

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
					const marked = await recordUnknownReversal(
						context.paymentRegistry,
						adapter,
						internalAdapter,
						refund.id,
						"sent",
					);
					if (marked && queues && resolved) {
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
			if (settledReceiptTxId === null) {
				if (
					isAwaitingReceipt(refund) &&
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
				const waiting = await changeReversalUnderLock(
					adapter,
					internalAdapter,
					refund.id,
					{ type: "WAIT_FOR_RECEIPT" },
					(current) => ({
						provider_metadata: {
							...rawPayloadSchema.parse(current.provider_metadata),
							awaiting_receipt: true,
							[AWAITING_RECEIPT_SINCE]:
								awaitingReceiptSince(current) ?? now().getTime(),
						},
					}),
				);
				if (!waiting)
					return {
						status: "skipped" as const,
						sendStatus: sendState.send_status,
					};
				settledReceiptTxId = await resolveSettledReceiptIdForRefund(
					internalAdapter,
					refund.payment_intent_id,
					latestAttempt,
				);
				if (settledReceiptTxId === null) {
					return { status: "awaiting_receipt" as const, refundId: refund.id };
				}
			}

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
						!canTransitionRefundReversalState(reversalSendState(locked), {
							type: "REQUEST",
						})
					) {
						return null;
					}
					const nextStatus = transitionSendState(lockedState.send_status, {
						type: "SEND",
					});
					if (nextStatus === null) return null;
					const sendTime = realClock.now();
					await internalAdapter.updateRefund(refund.id, {
						send_status: nextStatus,
						sent_at: sendTime,
						provider_metadata: reversalRequestMetadata(locked, sendTime),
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
				const marked = await recordUnknownReversal(
					context.paymentRegistry,
					adapter,
					internalAdapter,
					refund.id,
					"sent",
				);
				if (marked && queues) {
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
				await changeReversalUnderLock(
					adapter,
					internalAdapter,
					refund.id,
					{ type: "RELEASE" },
					(current) => ({
						provider_metadata: releaseReversalMetadata(current),
					}),
				);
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
						if (!locked || locked.provider_reference) return null;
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
								provider_metadata: releaseReversalMetadata(locked),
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
			const confirmingFailure =
				Boolean(refund.provider_reference) &&
				isReversalFailureUnconfirmed(refund);
			if (TERMINAL_REFUND_STATUSES.has(refund.status) && !confirmingFailure) {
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
			const storedEvents = confirmingFailure
				? []
				: sendState.sent_at !== null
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
				const jobId = refundCheckJobId(refund.id);
				if (deps.job?.id === jobId && !confirmingFailure) {
					const updated = await internalAdapter.findRefundById(refund.id);
					if (
						updated?.provider_reference &&
						isReversalFailureUnconfirmed(updated)
					) {
						const nextData = {
							refund_id: refund.id,
							attempt: 0,
							network: resolved.network.id,
						};
						await rescheduleActiveOrEnqueue(
							deps,
							jobId,
							{ type: "refund_check", data: nextData },
							0,
							async (queues, delay) => {
								await scheduleRefundCheckJob(queues, nextData, delay);
							},
						);
					}
				}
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
