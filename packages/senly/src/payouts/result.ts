import type { PaymentError } from "@senly/errors/types";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import {
	type Currency,
	EventsEnum,
	type Money,
	money,
	PayoutStatus,
	ProviderCallbackOutcome,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { recordCallbackOutcome } from "@/core/payments/inbound/callback-log";
import {
	paymentErrorForOwner,
	type PaymentErrorRegistry,
	providerResultError,
} from "@/core/payments/provider-errors";
import { storedProviderPayload } from "@/core/queue/workers/provider-calls";
import { runOnRowClock } from "@/core/queue/workers/shared";
import type { EventResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PayoutRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { PayoutResultJobData } from "@/core/types/queues.interface";

import { emitPayoutLifecycle } from "./lifecycle";
import {
	heldPayoutBalance,
	reclaimPayoutBalance,
	returnPayoutBalance,
} from "./payout-balance";
import { postSettledPayout } from "./payout-ledger";
import {
	FAILABLE_PAYOUT_STATUSES,
	readPayoutMetadataObject,
	SUCCEEDABLE_PAYOUT_STATUSES,
} from "./send-state";

const AMOUNT_MISMATCH_REASON = "payout_amount_mismatch";

const SUCCEEDED_AFTER_CANCEL_REASON = "payout_succeeded_after_cancel";

type ReviewReason =
	| typeof AMOUNT_MISMATCH_REASON
	| typeof SUCCEEDED_AFTER_CANCEL_REASON;

type PayoutOutcome =
	| { kind: "ignored" }
	| { kind: "succeeded" }
	| { kind: "failed"; error: PaymentError }
	| { kind: "review"; reason: ReviewReason };

type PayoutChange = {
	payout: PayoutRecord | null;
	providerEvent: { id: string } | null;
	outcome: PayoutOutcome;
};

const NOT_APPLIED: PayoutChange = {
	payout: null,
	providerEvent: null,
	outcome: { kind: "ignored" },
};

const resultFields = (data: PayoutResultJobData) => ({
	payout_result: {
		source: data.source,
		result_code: data.result_code,
		result_desc: data.result_description,
		transaction_id: data.provider_transaction_id ?? null,
		paid_amount: data.paid_amount ?? null,
		completed_at: data.completed_at ?? null,
	},
});

type PayoutResultFields = ReturnType<typeof resultFields>["payout_result"];

interface PaidPayoutMetadata {
	payout_result: PayoutResultFields;
	reconciliation?: {
		pending: boolean;
		reason: ReviewReason;
		flagged_at_ms: number;
	};
	balance_reclaimed?: number;
	balance_reclaim_shortfall?: number;
}

const feeFor = (
	context: PaymentContext,
	amount: Money<Currency>,
): number | null => {
	const fee = context.options.payouts?.fee?.(amount);
	return fee !== undefined && Number.isInteger(fee) && fee >= 0 ? fee : null;
};

const applyPayoutResult = async (
	data: PayoutResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: string,
	payout: PayoutRecord,
) => {
	const reportsPaid = data.result_code === 0;
	const rawPayload = await storedProviderPayload(
		internalAdapter,
		data.provider_callback_id,
		{
			result_code: data.result_code,
			result_desc: data.result_description,
			transaction_id: data.provider_transaction_id ?? null,
		},
	);

	let balanceEvent: EventResponse | null = null;
	const change = await (async () => {
		try {
			return await atomicStateChange(adapter, internalAdapter, {
				requireTransaction: true,
				execute: async (): Promise<PayoutChange> => {
					await internalAdapter.lockCustomer(payout.customer_id);
					balanceEvent = null;
					const providerEvent = await internalAdapter.createProviderEventRecord(
						{
							provider: data.provider,
							provider_account_id: data.provider_account_id,
							event_id: data.provider_event_id,
							event_type: "payout.result",
							raw_payload: rawPayload,
							payload_hash: data.provider_event_payload_hash,
							status: ProviderEventRecordStatus.PROCESSING,
						},
					);
					const finish = (
						row: PayoutRecord | null,
						outcome: PayoutOutcome,
					): PayoutChange => ({ payout: row, providerEvent, outcome });
					const ignored = async () => {
						await internalAdapter.updateProviderEventRecord(providerEvent.id, {
							status: ProviderEventRecordStatus.IGNORED,
							processed_at: realClock.now(),
						});
						return finish(null, { kind: "ignored" });
					};

					const current = await internalAdapter.lockPayout(data.payout_id);
					if (!current) return ignored();

					const metadata = readPayoutMetadataObject(current.provider_metadata);
					const flagReview = async (
						reason: ReviewReason,
						error: PaymentError,
					) => {
						const flaggedAt = realClock.now();
						const flagged = await internalAdapter.updatePayoutStatusIfCurrent(
							current.id,
							[current.status],
							{
								status: current.status,
								last_error: error,
								provider_metadata: {
									...metadata,
									...resultFields(data),
									reconciliation: {
										pending: true,
										reason,
										flagged_at_ms: flaggedAt.getTime(),
									},
								},
							},
						);
						return flagged
							? finish(flagged, { kind: "review", reason })
							: ignored();
					};

					const settleAsPaid = async (status: PayoutStatus) => {
						const fee = feeFor(
							context,
							money(current.amount, current.currency),
						);
						const held = await heldPayoutBalance(adapter, current);
						const reclaim =
							held === 0 && current.from_balance
								? await reclaimPayoutBalance(
										internalAdapter,
										adapter,
										current,
										{
											apiVersion,
											requestId: `cb:${data.provider_event_id}`,
										},
									)
								: null;
						const fromBalance = held > 0 ? held : (reclaim?.reclaimed ?? 0);
						const paidMetadata: PaidPayoutMetadata = {
							...metadata,
							...resultFields(data),
						};
						if (status === PayoutStatus.CANCELED) {
							paidMetadata.reconciliation = {
								pending: true,
								reason: SUCCEEDED_AFTER_CANCEL_REASON,
								flagged_at_ms: realClock.now().getTime(),
							};
						}
						if (reclaim) {
							paidMetadata.balance_reclaimed = reclaim.reclaimed;
							paidMetadata.balance_reclaim_shortfall =
								current.amount - reclaim.reclaimed;
						}
						const paidUpdate: Parameters<
							InternalAdapter["updatePayoutStatusIfCurrent"]
						>[2] = {
							status,
							succeeded_at: now(),
							fee,
							provider_metadata: paidMetadata,
						};
						if (status === PayoutStatus.SUCCEEDED) {
							paidUpdate.failed_at = null;
							paidUpdate.last_error = null;
						}
						if (data.provider_transaction_id) {
							paidUpdate.provider_reference = data.provider_transaction_id;
						}
						if (data.receiver_party_public_name) {
							paidUpdate.receiver_party_public_name =
								data.receiver_party_public_name;
						}
						if (status === PayoutStatus.CANCELED) {
							paidUpdate.last_error = paymentErrorForOwner(
								context.paymentRegistry,
								{ provider: current.provider },
								"payout_late_success",
								realClock.now(),
							);
						}
						const paid = await internalAdapter.updatePayoutStatusIfCurrent(
							current.id,
							[current.status],
							paidUpdate,
						);
						if (!paid) return ignored();
						balanceEvent = reclaim?.event ?? null;
						await postSettledPayout(adapter, paid, fromBalance);
						return finish(
							paid,
							status === PayoutStatus.CANCELED
								? { kind: "review", reason: SUCCEEDED_AFTER_CANCEL_REASON }
								: { kind: "succeeded" },
						);
					};

					if (reportsPaid) {
						const statusAllowsPaid =
							current.status === PayoutStatus.CANCELED ||
							SUCCEEDABLE_PAYOUT_STATUSES.includes(current.status);
						if (!statusAllowsPaid) return ignored();
						const providerSupportsCurrency =
							!context.paymentRegistry?.has(
								data.provider,
								current.test_clock_id ?? null,
							) ||
							context.paymentRegistry
								.adapter(data.provider, current.test_clock_id ?? null)
								.describe()
								.networks.some((network) =>
									network.assets.some(
										(asset) => asset.unit === current.currency,
									),
								);
						if (!providerSupportsCurrency) {
							return flagReview(
								AMOUNT_MISMATCH_REASON,
								paymentErrorForOwner(
									context.paymentRegistry,
									{ provider: current.provider },
									"payout_amount_mismatch",
									realClock.now(),
								),
							);
						}
						if (
							data.paid_amount !== undefined &&
							data.paid_amount !== current.amount
						) {
							return flagReview(
								AMOUNT_MISMATCH_REASON,
								paymentErrorForOwner(
									context.paymentRegistry,
									{ provider: current.provider },
									"payout_amount_mismatch",
									realClock.now(),
								),
							);
						}
						return settleAsPaid(
							current.status === PayoutStatus.CANCELED
								? PayoutStatus.CANCELED
								: PayoutStatus.SUCCEEDED,
						);
					}

					if (current.status !== PayoutStatus.PROCESSING) return ignored();
					const lastError = providerResultError(
						context,
						{ provider: data.provider },
						"payout",
						String(data.result_code),
						realClock.now(),
					);
					const failed = await internalAdapter.updatePayoutStatusIfCurrent(
						current.id,
						FAILABLE_PAYOUT_STATUSES,
						{
							status: PayoutStatus.FAILED,
							failed_at: now(),
							last_error: lastError,
							provider_metadata: { ...metadata, ...resultFields(data) },
						},
					);
					if (!failed) return ignored();
					balanceEvent = await returnPayoutBalance(
						internalAdapter,
						adapter,
						failed,
						{ apiVersion, requestId: `cb:${data.provider_event_id}` },
					);
					return finish(failed, { kind: "failed", error: lastError });
				},
				event: (result) => {
					if (!result.payout) return null;
					const base = {
						object_type: "payout",
						object_id: payout.id,
						api_version: apiVersion,
						request_id: `cb:${data.provider_event_id}`,
					};
					const { outcome } = result;
					if (outcome.kind === "succeeded") {
						return {
							...base,
							type: EventsEnum.PAYOUT_SUCCEEDED,
							data: { payout: result.payout },
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYOUT_SUCCEEDED,
								payout.id,
							),
						};
					}
					if (outcome.kind === "failed") {
						return {
							...base,
							type: EventsEnum.PAYOUT_FAILED,
							data: { payout: result.payout, error: outcome.error },
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYOUT_FAILED,
								payout.id,
							),
						};
					}
					if (outcome.kind === "review") {
						return {
							...base,
							type: EventsEnum.PAYOUT_REVIEW_REQUIRED,
							data: {
								payout: result.payout,
								review: {
									reason: outcome.reason,
									payout_amount: payout.amount,
									paid_amount: data.paid_amount ?? null,
								},
							},
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYOUT_REVIEW_REQUIRED,
								`${payout.id}:${outcome.reason}`,
							),
						};
					}
					return null;
				},
				afterEvent: async ({ result }) => {
					if (!result.providerEvent || result.outcome.kind === "ignored")
						return;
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
			if (isUniqueConstraintViolation(error)) {
				balanceEvent = null;
				return { result: NOT_APPLIED, event: null };
			}
			throw error;
		}
	})();
	await runCustomerBalanceEffects(context, { event: balanceEvent });

	const { outcome } = change.result;
	if (!change.result.payout || outcome.kind === "ignored") {
		await recordCallbackOutcome(context, data.provider_callback_id, {
			outcome: change.result.providerEvent
				? ProviderCallbackOutcome.PROCESSED
				: ProviderCallbackOutcome.DUPLICATE,
		});
		return;
	}
	const callbackOutcome: Parameters<typeof recordCallbackOutcome>[2] = {
		outcome:
			outcome.kind === "review"
				? ProviderCallbackOutcome.REFUSED
				: ProviderCallbackOutcome.PROCESSED,
		provider_event_record_id: change.result.providerEvent?.id,
	};
	if (outcome.kind === "review") {
		callbackOutcome.outcome_code = outcome.reason;
	}
	await recordCallbackOutcome(
		context,
		data.provider_callback_id,
		callbackOutcome,
	);

	if (outcome.kind === "review") {
		context.logger.error(
			new Error(
				`Payout ${payout.id}: M-PESA reported a result Senly did not settle (${outcome.reason}); left for reconciliation`,
			),
			{
				details: {
					operation: "payout_result_review_required",
					payoutId: payout.id,
					reason: outcome.reason,
				},
			},
		);
	}
	const succeeded = outcome.kind === "succeeded";
	const review = outcome.kind === "review";
	await emitPayoutLifecycle(
		context,
		internalAdapter,
		{ result: change.result.payout, event: change.event },
		{
			scope: succeeded
				? "payout.succeeded"
				: review
					? "payout.review_required"
					: "payout.failed",
			runtimeType: succeeded
				? "payout.succeeded"
				: review
					? "payout.review_required"
					: "payout.failed",
			action: succeeded ? "succeeded" : review ? "review_required" : "failed",
			objectId: payout.id,
			outcome: succeeded ? "succeeded" : "failed",
			before: payout,
			error:
				outcome.kind === "failed"
					? {
							name: "ProviderError",
							message: outcome.error.message,
							code: outcome.error.code,
							statusCode: 402,
						}
					: undefined,
		},
	);
};

export const applyPayoutCheckOutcome = (
	input: {
		payoutId: string;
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
	apiVersion: string,
) =>
	handlePayoutResult(
		{
			payout_id: input.payoutId,
			provider: input.provider,
			provider_account_id: input.account,
			provider_event_id: input.eventId,
			provider_event_payload_hash: input.eventPayloadHash,
			source: "status",
			result_code:
				input.outcome === "succeeded"
					? 0
					: (input.providerCode ?? input.outcome),
			result_description: `Payout ${input.outcome}`,
			provider_transaction_id: input.receipt ?? undefined,
			paid_amount: input.amount,
		},
		context,
		internalAdapter,
		adapter,
		apiVersion,
	);

export const handlePayoutResult = async (
	data: PayoutResultJobData,
	context: PaymentContext,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	apiVersion: string,
) => {
	const payout = await internalAdapter.findPayoutById(data.payout_id);
	if (!payout) {
		throw new Error(`Payout ${data.payout_id} not found`);
	}
	return runOnRowClock(internalAdapter, payout.test_clock_id, () =>
		applyPayoutResult(
			data,
			context,
			internalAdapter,
			adapter,
			apiVersion,
			payout,
		),
	);
};

export const markPayoutResultExhausted = (
	registry: PaymentErrorRegistry,
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	payoutId: string,
	providerEventId: string,
) =>
	runWithTransaction(adapter, async () => {
		const payout = await internalAdapter.lockPayout(payoutId);
		if (!payout || payout.status !== PayoutStatus.PROCESSING) return;
		const flaggedAt = realClock.now();
		await internalAdapter.updatePayout(payoutId, {
			last_error: paymentErrorForOwner(
				registry,
				{ provider: payout.provider },
				"payout_result_unapplied",
				flaggedAt,
			),
			provider_metadata: {
				...readPayoutMetadataObject(payout.provider_metadata),
				exhausted_result_event_id: providerEventId,
				reconciliation: {
					pending: true,
					reason: "payout_result_unapplied",
					flagged_at_ms: flaggedAt.getTime(),
				},
			},
		});
	});
