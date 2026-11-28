import { ApiError, PAYMENT_ERROR_DEFINITIONS } from "@senly/errors";
import { AuditAction, AuditActor, RefundStatus } from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { announceRevokedGrant } from "@/core/benefits/grant-service";
import { now } from "@/core/context/clock";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import type { ProviderAsset, TransferFact } from "@/core/payments/contract";
import { UNAVAILABLE_CHECK_RETRY_MS } from "@/core/payments/observe/thresholds";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import {
	type RecordedRefundTransferResult,
	recordRefundTransferOutcome,
	REFUND_DESTINATION_ROLE,
	type RefundTransferOutcome,
} from "@/core/payments/recorded-refund";
import {
	pausedRefundTransferClock,
	REFUND_TRANSFER_NOT_FOUND_AFTER_MS,
} from "@/core/payments/refund-transfer-clock";
import type { RefundResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

export const REFUND_TRANSFER_TIME_TOLERANCE_MS = 120_000;

export type RefundTransferField =
	| "network"
	| "asset"
	| "destination"
	| "source"
	| "time"
	| "amount";

export type RefundTransferCandidate = Pick<
	TransferFact,
	| "transaction"
	| "network"
	| "assetId"
	| "from"
	| "to"
	| "amount"
	| "occurredAt"
>;

export interface RefundTransferExpectation {
	transaction: string;
	network: string;
	assetId: string;
	asset: Pick<ProviderAsset, "decimals" | "step" | "unit">;
	amount: number;
	currency: string;
	destination: string;
	sources: readonly string[];
	sentAfter: Date | null;
	canonicalAddress: (value: string) => string | null;
}

export type RefundTransferVerdict =
	| { kind: "verified"; transfer: RefundTransferCandidate }
	| { kind: "rejected"; field: RefundTransferField };

const firstMismatch = (
	transfer: RefundTransferCandidate,
	expected: RefundTransferExpectation,
): RefundTransferField | null => {
	if (transfer.network !== expected.network) return "network";
	if (transfer.assetId !== expected.assetId) return "asset";
	if (expected.canonicalAddress(transfer.to) !== expected.destination) {
		return "destination";
	}
	const from =
		transfer.from === null ? null : expected.canonicalAddress(transfer.from);
	if (from === null || !expected.sources.includes(from)) return "source";
	if (
		expected.sentAfter !== null &&
		transfer.occurredAt.getTime() <
			expected.sentAfter.getTime() - REFUND_TRANSFER_TIME_TOLERANCE_MS
	) {
		return "time";
	}
	const sent = fromBaseUnits(transfer.amount, expected.asset).value;
	if (sent.currency !== expected.currency || sent.amount !== expected.amount) {
		return "amount";
	}
	return null;
};

const FIELD_ORDER: readonly RefundTransferField[] = [
	"network",
	"asset",
	"destination",
	"source",
	"time",
	"amount",
];

export const checkRefundTransfer = (
	transfers: readonly RefundTransferCandidate[],
	expected: RefundTransferExpectation,
): RefundTransferVerdict => {
	let closest: RefundTransferField = "asset";
	for (const transfer of transfers) {
		if (transfer.transaction !== expected.transaction) continue;
		const mismatch = firstMismatch(transfer, expected);
		if (mismatch === null) return { kind: "verified", transfer };
		if (FIELD_ORDER.indexOf(mismatch) > FIELD_ORDER.indexOf(closest)) {
			closest = mismatch;
		}
	}
	return { kind: "rejected", field: closest };
};

const refundTransferMetadataSchema = z
	.looseObject({ transfer_predates_refund: z.boolean().optional() })
	.catch({});

export type RecordedRefundCheck =
	| {
			status: "settled";
			refund: RefundResponse;
	  }
	| {
			status: "waiting";
			reason: "pending" | "not_found" | "unavailable";
			refund: RefundResponse;
	  }
	| { status: "closed"; refund: RefundResponse | null };

export const recordedRefundRecheckMs = (
	context: PaymentContext,
	refund: RefundResponse,
	reason: "pending" | "not_found" | "unavailable" | null,
	attempt: number,
): number => {
	if (reason === "unavailable" || refund.network === null) {
		return UNAVAILABLE_CHECK_RETRY_MS;
	}
	const timing = context.paymentRegistry
		.router()
		.byNetwork(refund.network, { testClock: refund.test_clock_id !== null })
		?.adapter.describe().timing;
	if (timing === undefined) return UNAVAILABLE_CHECK_RETRY_MS;
	return timing.checksAfterMs[attempt] ?? timing.checkEveryMs;
};

type RefundTransferErrorCode =
	| "refund_transfer_invalid"
	| "refund_transfer_reverted"
	| "refund_transfer_not_found";

const settledAttemptOf = async (
	context: PaymentContext,
	paymentIntentId: string,
) => {
	const attempts =
		await context.internalAdapter.listPaymentAttemptsForIntent(paymentIntentId);
	const settled = attempts.find(
		(attempt) =>
			attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE",
	);
	if (settled === undefined) {
		throw new Error(
			`Payment intent ${paymentIntentId} has no settled payment attempt to refund`,
		);
	}
	return settled;
};

const announceOutcome = async (
	context: PaymentContext,
	before: RefundResponse,
	settled: RecordedRefundTransferResult,
	outcome: RefundTransferOutcome,
	failureCode: RefundTransferErrorCode | null,
) => {
	const succeeded = outcome.kind === "verified";
	await runPostCommitEffects(
		{ context },
		{
			event: settled.event,
			scope: succeeded ? "refund.succeeded" : "refund.failed",
			task: async () => {
				emitEvent(context, {
					type: succeeded ? "refund.succeeded" : "refund.failed",
					data: buildEventData({
						domain: "refund",
						action: succeeded ? "succeeded" : "failed",
						outcome: succeeded ? "succeeded" : "failed",
						resource: settled.refund,
						apiEvent: getApiEventMeta(settled.event),
						error:
							outcome.kind === "verified" || failureCode === null
								? null
								: {
										name: "RefundTransferError",
										message: outcome.error.message,
										code: outcome.error.code,
										statusCode:
											PAYMENT_ERROR_DEFINITIONS[failureCode].statusCode,
									},
					}),
				});
				await context.internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.SYSTEM,
					object_type: "refund",
					object_id: settled.refund.id,
					changes: {
						before: {
							status: before.status,
							transfer_status: before.transfer_status,
						},
						after: {
							status: settled.refund.status,
							transfer_status: settled.refund.transfer_status,
							last_error: settled.refund.last_error,
						},
					},
					api_version: settled.event?.api_version ?? context.version,
				});
				for (const revoked of settled.revokedGrants) {
					await announceRevokedGrant(context, revoked);
				}
			},
		},
	);
};

export const checkRecordedRefundTransfer = async (
	context: PaymentContext,
	input: { refundId: string; apiVersion: string; requestId?: string },
	signal?: AbortSignal,
): Promise<RecordedRefundCheck> => {
	const { internalAdapter, paymentRegistry } = context;
	const refund = await internalAdapter.findRefundById(input.refundId);
	if (
		refund === null ||
		refund.status !== RefundStatus.PROCESSING ||
		refund.transfer_status !== "checking" ||
		refund.network === null ||
		refund.provider_receipt === null
	) {
		return { status: "closed", refund };
	}
	const currentTime = now();
	const clock = await internalAdapter.findRefundTransferClock(refund.id);
	const unavailable = async (): Promise<RecordedRefundCheck> => {
		await internalAdapter.setRefundTransferClock(
			refund.id,
			pausedRefundTransferClock(clock, currentTime),
		);
		return { status: "waiting", reason: "unavailable", refund };
	};
	const owner = paymentRegistry.router().byNetwork(refund.network, {
		testClock: refund.test_clock_id !== null,
	});
	if (owner === null || owner.adapter.collect === undefined) {
		return unavailable();
	}
	const collect = owner.adapter.collect;
	const network = refund.network;
	const lookup = await paymentRegistry.callsFor(owner.adapter).lookup(
		{
			network,
			transaction: refund.provider_receipt,
			purpose: "refund",
			prior: null,
			events: [],
			now: currentTime,
		},
		signal,
	);
	if (!lookup.ok) return unavailable();
	const errorOf = (code: RefundTransferErrorCode) =>
		paymentErrorForOwner(
			paymentRegistry,
			{ provider: refund.provider, network },
			code,
			currentTime,
		);
	let outcome: RefundTransferOutcome;
	let failureCode: RefundTransferErrorCode | null = null;
	switch (lookup.value.status) {
		case "pending": {
			const metadata = refundTransferMetadataSchema.parse(
				refund.provider_metadata,
			);
			const waiting = await internalAdapter.updateRefund(refund.id, {
				provider_metadata: {
					...metadata,
					seen_transfers: lookup.value.transfers.map((transfer) => ({
						transaction: transfer.transaction,
						asset_id: transfer.assetId,
						amount: transfer.amount.toString(),
						occurred_at: transfer.occurredAt.toISOString(),
						confirmations:
							transfer.finality === undefined
								? null
								: transfer.finality.reached.toString(),
					})),
				},
			});
			await internalAdapter.setRefundTransferClock(refund.id, {
				not_found_since: null,
				checked_at: currentTime,
			});
			return { status: "waiting", reason: "pending", refund: waiting };
		}
		case "not_found": {
			const since = clock?.not_found_since ?? currentTime;
			if (
				currentTime.getTime() - since.getTime() <
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS
			) {
				await internalAdapter.setRefundTransferClock(refund.id, {
					not_found_since: since,
					checked_at: currentTime,
				});
				return { status: "waiting", reason: "not_found", refund };
			}
			failureCode = "refund_transfer_not_found";
			outcome = { kind: "missing", error: errorOf(failureCode) };
			break;
		}
		case "failed":
			failureCode = "refund_transfer_reverted";
			outcome = { kind: "rejected", error: errorOf(failureCode) };
			break;
		case "final": {
			const attempt = await settledAttemptOf(context, refund.payment_intent_id);
			const parties = await internalAdapter.listRefundPartiesForRefunds([
				refund.id,
			]);
			const destination = parties.find(
				(party) => party.role === REFUND_DESTINATION_ROLE,
			);
			const canonicalAddress = (value: string) =>
				collect.normalizePayer(network, value);
			const metadata = refundTransferMetadataSchema.parse(
				refund.provider_metadata,
			);
			const sources = [
				...owner.network.accounts,
				...(refund.source_override ? (owner.network.refundSources ?? []) : []),
			].flatMap((address) => canonicalAddress(address) ?? []);
			const asset = owner.network.assets.find(
				(candidate) => candidate.id === attempt.asset_id,
			);
			const verdict: RefundTransferVerdict =
				asset === undefined
					? { kind: "rejected", field: "asset" }
					: checkRefundTransfer(lookup.value.transfers, {
							transaction: refund.provider_receipt,
							network: attempt.network,
							assetId: attempt.asset_id,
							asset,
							amount: refund.amount,
							currency: refund.currency,
							destination:
								destination === undefined
									? ""
									: (canonicalAddress(destination.payer_identifier) ?? ""),
							sources,
							sentAfter:
								metadata.transfer_predates_refund === true
									? null
									: new Date(refund.created_at * 1000),
							canonicalAddress,
						});
			if (verdict.kind === "verified") {
				outcome = { kind: "verified", sentFrom: verdict.transfer.from };
				break;
			}
			failureCode = "refund_transfer_invalid";
			outcome = {
				kind: "rejected",
				error: { ...errorOf(failureCode), details: { field: verdict.field } },
			};
			break;
		}
	}
	try {
		const settled = await recordRefundTransferOutcome(
			context,
			{ refundId: refund.id, reference: refund.provider_receipt, outcome },
			{ apiVersion: input.apiVersion, requestId: input.requestId },
		);
		await announceOutcome(context, refund, settled, outcome, failureCode);
		return { status: "settled", refund: settled.refund };
	} catch (error) {
		if (
			error instanceof ApiError &&
			error.errorCode === "REFUND_ALREADY_PROCESSING"
		) {
			return {
				status: "closed",
				refund: await internalAdapter.findRefundById(refund.id),
			};
		}
		throw error;
	}
};
