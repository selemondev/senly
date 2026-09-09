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

/**
 * Status sweep — lost-callback recovery.
 *
 * Provider callbacks can be lost, delayed, or never delivered. The sweep finds
 * payment intents stuck in a non-terminal state past a threshold, asks the
 * provider for the authoritative state (e.g. M-Pesa STK Query), and converges
 * them. It guarantees every `PROCESSING`/`REQUIRES_*` intent eventually reaches
 * a terminal state even if no callback ever arrives (§12).
 *
 * Safety: a *confirmed* payment is never applied here directly — doing so would
 * risk an intent marked SUCCEEDED without the matching transaction/invoice
 * writes. Instead the sweep delegates application to the same idempotent path a
 * real callback uses (`onConfirmed`, e.g. enqueue a payment callback), so both
 * the fast path (callback) and the convergence path (sweep) deduplicate on the
 * same keys. Only a *definitive failure* is applied inline (a safe, no-money
 * compare-and-set to FAILED).
 */

/** Intent statuses that are not yet terminal and may need a status query. */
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
	/** When the intent last changed, in epoch ms. */
	updatedAtMs: number;
}

export interface SelectStaleOptions {
	/** Current time in epoch ms. */
	now: number;
	/** How long an intent may sit non-terminal before it is swept. */
	thresholdMs: number;
}

/**
 * Pure selection: which non-terminal intents are old enough to query and have a
 * provider reference to query by.
 */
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

/** Pure: map an authoritative provider state to a recovery action. */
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
	/**
	 * Routes a provider-confirmed payment through the idempotent application path
	 * (e.g. enqueue the same payment-callback job a real callback would). Omitted
	 * in pure/unit contexts.
	 */
	onConfirmed?: (args: {
		intent: Pick<PaymentIntentResponse, "id">;
		state: NormalizedTransactionState;
	}) => Promise<void>;
	/** Clock injection for deterministic tests. */
	now?: () => Date;
}

export type SweepOutcome =
	| { polled: false; reason: "unsupported" | "no_reference" }
	| { polled: true; action: RecoveryDecision["action"]; transitioned: boolean };

/**
 * Query one intent's authoritative state and converge it. Idempotent: applying
 * a transition the intent already left is a no-op (compare-and-set), so the
 * sweep is safe to re-run and safe to race against a late callback.
 */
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
		// Delegate money application to the idempotent callback path; never write
		// money state from the sweep directly.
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

/**
 * Stale-refund sweep — timeout recovery for reversals.
 *
 * A refund enters PROCESSING when its reversal is accepted by Daraja, and it
 * only leaves PROCESSING when the async reversal Result callback arrives. Daraja
 * exposes no reversal-status query API in this codebase, so a Result that is
 * never delivered would strand the refund in PROCESSING forever. After a
 * generous timeout the sweep gives up and CAS PROCESSING→FAILED via the same
 * atomic/dedup path the worker's failure branch uses, emitting refund.failed.
 *
 * Unlike the payment sweep there is nothing to *query*, so the decision is
 * purely age-based: a PROCESSING refund older than the threshold is failed.
 */
export interface StaleRefundCandidate {
	id: string;
	status: RefundStatus;
	/** When the refund last changed, in epoch ms. */
	updatedAtMs: number;
}

/**
 * Pure selection: which PROCESSING refunds are old enough to be declared timed
 * out. A refund in any terminal state (or not yet PROCESSING) is never swept.
 */
export const selectStaleRefunds = <T extends StaleRefundCandidate>(
	candidates: readonly T[],
	{ now, thresholdMs }: SelectStaleOptions,
): T[] =>
	candidates.filter(
		(candidate) =>
			candidate.status === RefundStatus.PROCESSING &&
			now - candidate.updatedAtMs >= thresholdMs,
	);

/**
 * Reconcile a stale PROCESSING refund WITHOUT terminalizing it by age.
 *
 * A reversal whose async Result was never delivered would strand the refund in
 * PROCESSING. Failing it by age is unsafe: the reversal may have SUCCEEDED and
 * only the result was lost, so a FAILED verdict would misstate that money moved
 * (merchant-ledger.md P6). Instead we ask the provider for the actual status
 * (Transaction Status covers reversals) and mark the refund for reconciliation,
 * leaving it PROCESSING for the confirmed result — or an operator — to resolve.
 * No SUCCESS or FAILURE is recorded by assumption.
 *
 * NOTE (follow-up): the async Transaction Status RESULT does not yet auto-resolve
 * the refund — its result envelope carries the status-query's own conversation
 * id, not the reversal's, so it does not correlate through the existing
 * reversal-result path. Auto-resolution is gated on confirming that envelope
 * against real Daraja; today the query nudges the provider and the refund is
 * surfaced for reconciliation rather than falsely failed.
 */
export interface ReconcileStaleRefundDeps {
	/** Best-effort provider status query (Transaction Status) for the reversal. */
	queryReversalStatus: () => Promise<unknown>;
	/** Persist a reconciliation-pending marker on the refund (no status change). */
	/** Persist the reconciliation marker; `statusQueried` reflects whether the
	 * provider status query actually ran (false when it threw / was skipped). */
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
	// Surface the refund for reconciliation regardless — never terminalize by age.
	await deps.markReconciliationPending(queried);
	if (queried) {
		deps.logger?.warn(
			"Stale refund: initiated provider status query, awaiting confirmed result (never failed by age)",
			{ refundId: refund.id },
		);
	}
	return { action: queried ? "status_query_initiated" : "status_query_failed" };
};
