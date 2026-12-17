import {
	ProviderRequestStatus,
	transitionProviderRequest,
} from "@senly/machines";
import { payoutLifecycle } from "@senly/machines/payout/payout.transition.machine";
import { EventsEnum, money, PayoutStatus } from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { fromBaseUnits, toBaseUnits } from "@/core/payments/asset-amount";
import { providerResultError } from "@/core/payments/provider-errors";
import { emitPayoutLifecycle } from "@/core/payouts/lifecycle";
import { returnPayoutBalance } from "@/core/payouts/payout-balance";
import { applyPayoutCheckOutcome } from "@/core/payouts/result";
import type { EventResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type {
	PayoutCheckJobData,
	PayoutSendJobData,
} from "@/core/types/queues.interface";

import { payoutCheckJobId, schedulePayoutCheckJob } from "../queues/jobs";
import {
	MAX_CHECK_STEPS,
	type NeutralJobDependencies,
	delayUnresolvableNetwork,
	eventHashOf,
	invokeOnceWithSignal,
	loadStoredFacts,
	rescheduleActiveOrEnqueue,
	resolveProviderNetwork,
	runWithOptionalRowClock,
	transitionSendState,
} from "./neutral-payment-jobs";

const PAYOUT_FAILED_SOURCES = payoutLifecycle.sources({
	type: "PAYOUT_FAILED",
});

const TERMINAL_PAYOUT_STATUSES: ReadonlySet<PayoutStatus> = new Set([
	PayoutStatus.SUCCEEDED,
	PayoutStatus.FAILED,
	PayoutStatus.CANCELED,
]);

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
			const asset = resolved.network.assets.find(
				(entry) => entry.unit === payout.currency,
			);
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
