import { type PaymentError } from "@senly/errors/types";
import { ProviderRequestStatus } from "@senly/machines";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import type { ResolvedProviderError } from "@senly/provider";
import {
	type Currency,
	EventsEnum,
	type Money,
	money,
	PayoutStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now, realClock } from "@/core/context/clock";
import { runCustomerBalanceEffects } from "@/core/customer-balance";
import {
	isUniqueConstraintViolation,
	violatesConstraint,
} from "@/core/idempotency";
import {
	paymentErrorForOwner,
	configuredFailure,
} from "@/core/payments/provider-errors";
import { serializeProviderPayload } from "@/core/providers/provider-events";
import type { EventResponse } from "@/core/schemas";
import type { PaymentContext, PayoutRecord } from "@/core/types/context";

import { emitPayoutLifecycle } from "./lifecycle";
import {
	heldPayoutBalance,
	reclaimPayoutBalance,
	returnPayoutBalance,
} from "./payout-balance";
import { postSettledPayout } from "./payout-ledger";
import { samePayout } from "./provider";
import {
	FAILABLE_PAYOUT_STATUSES,
	readPayoutMetadataObject,
} from "./send-state";

const AMOUNT_MISMATCH_REASON = "payout_amount_mismatch";

export type ConfiguredReviewReason =
	| "payment_mismatch"
	| "invalid_provider_response"
	| "payout_checks_exhausted"
	| "payout_receipt_conflict";
type ReviewReason = ConfiguredReviewReason | typeof AMOUNT_MISMATCH_REASON;

type PayoutOutcome =
	| { type: "ignored" }
	| { type: "succeeded" }
	| { type: "failed"; error: PaymentError; statusCode: number }
	| { type: "review"; reason: ReviewReason };

type PayoutChange = {
	payout: PayoutRecord | null;
	providerEvent: { id: string } | null;
	outcome: PayoutOutcome;
};

const NOT_APPLIED: PayoutChange = {
	payout: null,
	providerEvent: null,
	outcome: { type: "ignored" },
};

const feeFor = (
	context: PaymentContext,
	amount: Money<Currency>,
): number | null => {
	const fee = context.options.payouts?.fee?.(amount);
	return fee !== undefined && Number.isSafeInteger(fee) && fee >= 0
		? fee
		: null;
};

export class PayoutReceiptConflict extends Error {}

export async function settleConfiguredPayout(
	context: PaymentContext,
	payout: PayoutRecord,
	sealed: string,
	account: string,
	verified:
		| { type: "failed"; error: ResolvedProviderError }
		| {
				type: "succeeded";
				receipt: string;
				providerReference: string;
				money: Money<Currency>;
				occurredAt: Date;
		  }
		| { type: "review"; reason: ConfiguredReviewReason },
	{
		eventId,
		payloadHash,
		evidence,
	}: {
		eventId: string;
		payloadHash: string;
		evidence: { processed(): Promise<void> } | null;
	},
) {
	const { adapter, internalAdapter, version: apiVersion } = context;
	const resultFields = {
		payout_result: {
			source: "status",
			result_code:
				verified.type === "succeeded"
					? 0
					: verified.type === "failed"
						? verified.error.code
						: verified.reason,
			result_desc: "Payout " + verified.type,
			transaction_id: verified.type === "succeeded" ? verified.receipt : null,
			paid_amount: verified.type === "succeeded" ? verified.money.amount : null,
			completed_at:
				verified.type === "succeeded" ? verified.occurredAt.getTime() : null,
		},
	};
	const rawPayload = serializeProviderPayload(resultFields.payout_result);
	let balanceEvent: EventResponse | null = null;
	const change = await (async () => {
		try {
			return await atomicStateChange(adapter, internalAdapter, {
				requireTransaction: true,
				execute: async (): Promise<PayoutChange> => {
					await internalAdapter.lockCustomer(payout.customer_id);
					balanceEvent = null;
					const current = await internalAdapter.lockPayout(payout.id);
					if (!current) return NOT_APPLIED;
					const state = await internalAdapter.findPayoutSendState(current.id);
					if (
						!samePayout(current, payout) ||
						current.status !== PayoutStatus.PROCESSING ||
						current.conversation_id !== payout.conversation_id ||
						!state ||
						state.configured !== sealed ||
						state.send_status === ProviderRequestStatus.NOT_SENT ||
						state.send_status === ProviderRequestStatus.EXHAUSTED
					)
						return NOT_APPLIED;
					const providerEvent = await internalAdapter.createProviderEventRecord(
						{
							provider: payout.provider,
							provider_account_id: account,
							event_id: eventId,
							event_type: "payout.result",
							raw_payload: rawPayload,
							payload_hash: payloadHash,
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
						return finish(null, { type: "ignored" });
					};

					const metadata = readPayoutMetadataObject(current.provider_metadata);
					delete metadata.reconciliation;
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
									...resultFields,
									configured_payout: sealed,
									reconciliation: {
										pending: true,
										reason,
										flagged_at_ms: flaggedAt.getTime(),
									},
								},
							},
						);
						return flagged
							? finish(flagged, { type: "review", reason })
							: ignored();
					};

					if (verified.type === "review")
						return flagReview(
							verified.reason,
							paymentErrorForOwner(
								context.paymentRegistry,
								current,
								"payout_outcome_unknown",
								realClock.now(),
							),
						);

					if (verified.type === "succeeded") {
						if (
							verified.money.currency !== current.currency ||
							verified.money.amount !== current.amount
						)
							return flagReview(
								AMOUNT_MISMATCH_REASON,
								paymentErrorForOwner(
									context.paymentRegistry,
									current,
									"payout_amount_mismatch",
									realClock.now(),
								),
							);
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
											requestId: `cb:${eventId}`,
										},
									)
								: null;
						const fromBalance = held > 0 ? held : (reclaim?.reclaimed ?? 0);

						const paid = await internalAdapter.updatePayoutStatusIfCurrent(
							current.id,
							[PayoutStatus.PROCESSING],
							{
								status: PayoutStatus.SUCCEEDED,
								send_status: ProviderRequestStatus.ANSWERED,
								conversation_id: verified.providerReference,
								provider_reference: verified.receipt,
								succeeded_at: verified.occurredAt,
								failed_at: null,
								last_error: null,
								fee,
								provider_metadata: {
									...metadata,
									...resultFields,
									...(reclaim && {
										balance_reclaimed: reclaim.reclaimed,
										balance_reclaim_shortfall:
											current.amount - reclaim.reclaimed,
									}),
								},
							},
						);
						if (!paid) return ignored();
						balanceEvent = reclaim?.event ?? null;
						await postSettledPayout(adapter, paid, fromBalance);
						return finish(paid, { type: "succeeded" });
					}
					const lastError = configuredFailure(
						context.paymentRegistry,
						current,
						"payout",
						verified.error,
					);
					const failed = await internalAdapter.updatePayoutStatusIfCurrent(
						current.id,
						FAILABLE_PAYOUT_STATUSES,
						{
							status: PayoutStatus.FAILED,
							send_status: ProviderRequestStatus.ANSWERED,
							failed_at: now(),
							last_error: lastError,
							provider_metadata: { ...metadata, ...resultFields },
						},
					);
					if (!failed) return ignored();
					balanceEvent = await returnPayoutBalance(
						internalAdapter,
						adapter,
						failed,
						{ apiVersion, requestId: `cb:${eventId}` },
					);
					return finish(failed, {
						type: "failed",
						error: lastError,
						statusCode: verified.error.statusCode ?? 402,
					});
				},
				event: (result) => {
					if (!result.payout) return null;
					const base = {
						object_type: "payout",
						object_id: payout.id,
						api_version: apiVersion,
						request_id: `cb:${eventId}`,
					};
					const { outcome } = result;
					if (outcome.type === "succeeded") {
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
					if (outcome.type === "failed") {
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
					if (outcome.type === "review") {
						return {
							...base,
							type: EventsEnum.PAYOUT_REVIEW_REQUIRED,
							data: {
								payout: result.payout,
								review: {
									reason: outcome.reason,
									payout_amount: payout.amount,
									paid_amount:
										verified.type === "succeeded" &&
										verified.money.currency === payout.currency
											? verified.money.amount
											: null,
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
					if (!result.providerEvent || result.outcome.type === "ignored")
						return;
					await internalAdapter.updateProviderEventRecord(
						result.providerEvent.id,
						{
							status: ProviderEventRecordStatus.PROCESSED,
							processed_at: realClock.now(),
						},
					);
					if (result.outcome.type !== "review") await evidence?.processed();
				},
			});
		} catch (error) {
			if (isUniqueConstraintViolation(error)) {
				const saved = await internalAdapter.findProviderEventRecord(
					payout.provider,
					account,
					eventId,
				);
				if (
					(saved && saved.payload_hash !== payloadHash) ||
					violatesConstraint(error, "payouts_provider_reference_key")
				)
					throw new PayoutReceiptConflict();
				if (!saved) throw error;
				balanceEvent = null;
				return { result: NOT_APPLIED, event: null };
			}
			throw error;
		}
	})();
	await runCustomerBalanceEffects(context, { event: balanceEvent });

	const { outcome } = change.result;
	if (!change.result.payout || outcome.type === "ignored") return;
	if (outcome.type === "review") {
		context.logger.error(
			new Error(
				`Payout ${payout.id}: the provider reported a result Senly did not settle (${outcome.reason}); left for reconciliation`,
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
	const succeeded = outcome.type === "succeeded";
	const review = outcome.type === "review";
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
				outcome.type === "failed"
					? {
							name: "ProviderError",
							message: outcome.error.message,
							code: outcome.error.code,
							statusCode: outcome.statusCode,
						}
					: undefined,
		},
	);
}
