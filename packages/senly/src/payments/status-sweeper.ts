import {
	PaymentIntentStatus,
	RefundStatus,
	TransactionStatus,
} from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

import type {
	NormalizedTransactionState,
	PaymentProvider,
} from "./provider-registry";

// A confirmed payment goes through the same idempotent path as a real callback so both dedupe on the
// same keys; only a definitive failure is applied inline, as a no-money CAS to FAILED.

const NON_TERMINAL_STATUSES: readonly PaymentIntentStatus[] = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];
const NON_TERMINAL_SET = new Set(NON_TERMINAL_STATUSES);

export interface StaleIntentCandidate {
	id: string;
	status: PaymentIntentStatus;
	providerTransactionId: string | null;
	/** Epoch ms. */
	updatedAtMs: number;
}

export interface SelectStaleOptions {
	now: number;
	thresholdMs: number;
}

export const selectStaleIntents = <T extends StaleIntentCandidate>(
	candidates: readonly T[],
	{ now, thresholdMs }: SelectStaleOptions,
): T[] =>
	candidates.filter(
		(candidate) =>
			NON_TERMINAL_SET.has(candidate.status) &&
			candidate.providerTransactionId !== null &&
			candidate.providerTransactionId !== "" &&
			now - candidate.updatedAtMs >= thresholdMs,
	);

export type RecoveryDecision =
	| { action: "none" }
	| { action: "recover_success" }
	| { action: "mark_failed" };

export const classifyRecovery = (
	state: NormalizedTransactionState,
): RecoveryDecision => {
	if (state.status === TransactionStatus.COMPLETED) {
		return { action: "recover_success" };
	}
	if (
		state.status === TransactionStatus.FAILED ||
		state.status === TransactionStatus.REVERSED
	) {
		return { action: "mark_failed" };
	}
	return { action: "none" };
};

export interface SweepIntentDeps {
	provider: PaymentProvider;
	internalAdapter: Pick<InternalAdapter, "updatePaymentIntentStatusIfCurrent">;
	/** Routes a confirmed payment through the idempotent callback path; omitted in unit tests. */
	onConfirmed?: (args: {
		intent: Pick<PaymentIntentResponse, "id">;
		state: NormalizedTransactionState;
	}) => Promise<void>;
	now?: () => Date;
}

export type SweepOutcome =
	| { polled: false; reason: "unsupported" | "no_reference" }
	| { polled: true; action: RecoveryDecision["action"]; transitioned: boolean };

/** Safe to re-run and to race a late callback, because every transition is a compare-and-set. */
export const sweepIntent = async (
	intent: Pick<PaymentIntentResponse, "id" | "provider_transaction_id">,
	deps: SweepIntentDeps,
): Promise<SweepOutcome> => {
	if (!deps.provider.queryStatus) {
		return { polled: false, reason: "unsupported" };
	}
	if (!intent.provider_transaction_id) {
		return { polled: false, reason: "no_reference" };
	}

	const state = await deps.provider.queryStatus({
		providerTransactionId: intent.provider_transaction_id,
	});
	const decision = classifyRecovery(state);

	if (decision.action === "recover_success") {
		// The sweep never writes money state directly.
		await deps.onConfirmed?.({ intent: { id: intent.id }, state });
		return { polled: true, action: "recover_success", transitioned: false };
	}

	if (decision.action === "mark_failed") {
		const updated =
			await deps.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[...NON_TERMINAL_STATUSES],
				{
					status: PaymentIntentStatus.FAILED,
					last_error: {
						code: "PROVIDER_STATUS_FAILED",
						message: "Provider status query returned a failed/reversed state.",
						timestamp: (deps.now?.() ?? new Date()).toISOString(),
					},
				},
			);
		return {
			polled: true,
			action: "mark_failed",
			transitioned: Boolean(updated),
		};
	}

	return { polled: true, action: "none", transitioned: false };
};

export interface StaleRefundCandidate {
	id: string;
	status: RefundStatus;
	/** Epoch ms. */
	updatedAtMs: number;
}

export const selectStaleRefunds = <T extends StaleRefundCandidate>(
	candidates: readonly T[],
	{ now, thresholdMs }: SelectStaleOptions,
): T[] =>
	candidates.filter(
		(candidate) =>
			candidate.status === RefundStatus.PROCESSING &&
			now - candidate.updatedAtMs >= thresholdMs,
	);

// Never fail a refund by age: the reversal may have succeeded with its Result lost.
// The status result can't settle it either, since it carries the query's conversation id, not the reversal's.
export interface ReconcileStaleRefundDeps {
	queryReversalStatus: () => Promise<unknown>;
	/** `statusQueried` is false when the status query threw or was skipped. */
	markReconciliationPending: (statusQueried: boolean) => Promise<unknown>;
	logger?: {
		warn: (message: string, fields?: Record<string, unknown>) => void;
	};
}

export type StaleRefundReconcileOutcome =
	| { action: "status_query_initiated" }
	| { action: "status_query_failed" };

export const reconcileStaleRefund = async (
	refund: { id: string },
	deps: ReconcileStaleRefundDeps,
): Promise<StaleRefundReconcileOutcome> => {
	let queried = false;
	try {
		await deps.queryReversalStatus();
		queried = true;
	} catch (error) {
		deps.logger?.warn(
			"Stale refund: provider status query failed; leaving PROCESSING for reconciliation (never failed by age)",
			{
				refundId: refund.id,
				error: error instanceof Error ? error.message : String(error),
			},
		);
	}
	await deps.markReconciliationPending(queried);
	if (queried) {
		deps.logger?.warn(
			"Stale refund: initiated provider status query, awaiting confirmed result (never failed by age)",
			{ refundId: refund.id },
		);
	}
	return { action: queried ? "status_query_initiated" : "status_query_failed" };
};
