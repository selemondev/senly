import type { LogFieldInput } from "@senly/logger";
import { RefundStatus, TransactionStatus } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";

export interface NormalizedTransactionState {
	status: TransactionStatus | null;
	providerReference: string | null;
	amount: number | null;
	raw: unknown;
}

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
	queryStatus?: (
		providerReference: string,
	) => Promise<NormalizedTransactionState>;
	onConfirmed: (args: {
		intent: Pick<PaymentIntentResponse, "id">;
		state: NormalizedTransactionState;
	}) => Promise<void>;
	onFailed: (args: {
		intent: Pick<PaymentIntentResponse, "id">;
		state: NormalizedTransactionState;
	}) => Promise<void>;
}

export type SweepOutcome =
	| { polled: false; reason: "unsupported" | "no_reference" }
	| { polled: true; action: RecoveryDecision["action"] };

export const sweepIntent = async (
	intent: Pick<PaymentIntentResponse, "id"> & {
		provider_transaction_id: string | null;
	},
	deps: SweepIntentDeps,
): Promise<SweepOutcome> => {
	if (!deps.queryStatus) {
		return { polled: false, reason: "unsupported" };
	}
	if (!intent.provider_transaction_id) {
		return { polled: false, reason: "no_reference" };
	}

	const state = await deps.queryStatus(intent.provider_transaction_id);
	const decision = classifyRecovery(state);

	if (decision.action === "recover_success") {
		await deps.onConfirmed({ intent: { id: intent.id }, state });
	} else if (decision.action === "mark_failed") {
		await deps.onFailed({ intent: { id: intent.id }, state });
	}

	return { polled: true, action: decision.action };
};

export interface SelectStaleOptions {
	now: number;
	thresholdMs: number;
}

export interface StaleRefundCandidate {
	id: string;
	status: RefundStatus;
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

export interface ReconcileStaleRefundDeps {
	// STRUCTURAL: awaited only for completion; callers return provider status query responses that Promise<void> would reject.
	queryReversalStatus: () => Promise<unknown>;
	// STRUCTURAL: awaited only for completion; callers return booleans that Promise<void> would reject.
	markReconciliationPending: (statusQueried: boolean) => Promise<unknown>;
	logger?: {
		warn: (message: string, fields?: LogFieldInput) => void;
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
				error: {
					message: error instanceof Error ? error.message : String(error),
				},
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
