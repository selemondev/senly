import {
	PaymentIntentStatus,
	RefundStatus,
	TransactionStatus,
} from "@senly/shared";
import { describe, expect, test } from "vitest";

import type {
	NormalizedTransactionState,
	PaymentProvider,
} from "@/core/payments/provider-registry";
import type {
	StaleIntentCandidate,
	StaleRefundCandidate,
} from "@/core/payments/status-sweeper";
import {
	classifyRecovery,
	reconcileStaleRefund,
	selectStaleIntents,
	selectStaleRefunds,
	sweepIntent,
} from "@/core/payments/status-sweeper";

const NOW = 1_000_000_000_000;

const candidate = (
	overrides: Partial<StaleIntentCandidate> = {},
): StaleIntentCandidate => ({
	id: "pi_1",
	status: PaymentIntentStatus.PROCESSING,
	providerTransactionId: "ws_CO_1",
	updatedAtMs: NOW - 10 * 60 * 1000,
	...overrides,
});

const providerWithStatus = (
	status: TransactionStatus | null,
): PaymentProvider => ({
	id: "DARAJA" as PaymentProvider["id"],
	capabilities: () => [],
	supports: () => true,
	initiate: async () => {},
	queryStatus: async (): Promise<NormalizedTransactionState> => ({
		status,
		providerReference: "ws_CO_1",
		amount: null,
		raw: {},
	}),
});

describe("selectStaleIntents", () => {
	test("selects non-terminal, referenced intents older than the threshold", () => {
		const result = selectStaleIntents([candidate()], {
			now: NOW,
			thresholdMs: 5 * 60 * 1000,
		});
		expect(result).toHaveLength(1);
	});

	test("excludes intents within the threshold", () => {
		const result = selectStaleIntents(
			[candidate({ updatedAtMs: NOW - 1000 })],
			{ now: NOW, thresholdMs: 5 * 60 * 1000 },
		);
		expect(result).toHaveLength(0);
	});

	test("excludes terminal intents", () => {
		const result = selectStaleIntents(
			[candidate({ status: PaymentIntentStatus.SUCCEEDED })],
			{ now: NOW, thresholdMs: 5 * 60 * 1000 },
		);
		expect(result).toHaveLength(0);
	});

	test("excludes intents with no provider reference", () => {
		const result = selectStaleIntents(
			[candidate({ providerTransactionId: null })],
			{ now: NOW, thresholdMs: 5 * 60 * 1000 },
		);
		expect(result).toHaveLength(0);
	});
});

describe("selectStaleRefunds", () => {
	const refund = (
		overrides: Partial<StaleRefundCandidate> = {},
	): StaleRefundCandidate => ({
		id: "re_1",
		status: RefundStatus.PROCESSING,
		updatedAtMs: NOW - 40 * 60 * 1000,
		...overrides,
	});

	const opts = { now: NOW, thresholdMs: 30 * 60 * 1000 };

	test("selects PROCESSING refunds older than the threshold", () => {
		expect(selectStaleRefunds([refund()], opts)).toHaveLength(1);
	});

	test("excludes refunds within the threshold", () => {
		expect(
			selectStaleRefunds([refund({ updatedAtMs: NOW - 1000 })], opts),
		).toHaveLength(0);
	});

	test("excludes non-PROCESSING refunds", () => {
		expect(
			selectStaleRefunds([refund({ status: RefundStatus.SUCCEEDED })], opts),
		).toHaveLength(0);
		expect(
			selectStaleRefunds([refund({ status: RefundStatus.FAILED })], opts),
		).toHaveLength(0);
	});
});

describe("classifyRecovery", () => {
	const state = (
		status: TransactionStatus | null,
	): NormalizedTransactionState => ({
		status,
		providerReference: null,
		amount: null,
		raw: {},
	});

	test("COMPLETED → recover_success", () => {
		expect(classifyRecovery(state(TransactionStatus.COMPLETED)).action).toBe(
			"recover_success",
		);
	});

	test("FAILED/REVERSED → mark_failed", () => {
		expect(classifyRecovery(state(TransactionStatus.FAILED)).action).toBe(
			"mark_failed",
		);
		expect(classifyRecovery(state(TransactionStatus.REVERSED)).action).toBe(
			"mark_failed",
		);
	});

	test("indeterminate (null) → none", () => {
		expect(classifyRecovery(state(null)).action).toBe("none");
	});
});

describe("sweepIntent", () => {
	const intent = { id: "pi_1", provider_transaction_id: "ws_CO_1" };

	test("delegates a confirmed payment to onConfirmed and does not mutate state", async () => {
		let confirmed = false;
		let casCalls = 0;
		const outcome = await sweepIntent(intent, {
			provider: providerWithStatus(TransactionStatus.COMPLETED),
			internalAdapter: {
				updatePaymentIntentStatusIfCurrent: async () => {
					casCalls += 1;
					return null;
				},
			},
			onConfirmed: async () => {
				confirmed = true;
			},
		});

		expect(outcome).toEqual({
			polled: true,
			action: "recover_success",
			transitioned: false,
		});
		expect(confirmed).toBe(true);
		// Money state is never written from the sweep directly.
		expect(casCalls).toBe(0);
	});

	test("marks a failed payment via compare-and-set", async () => {
		let casArgs: unknown;
		const outcome = await sweepIntent(intent, {
			provider: providerWithStatus(TransactionStatus.FAILED),
			internalAdapter: {
				updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
					casArgs = { id, statuses, data };
					return { id } as never;
				},
			},
		});

		expect(outcome).toEqual({
			polled: true,
			action: "mark_failed",
			transitioned: true,
		});
		expect((casArgs as { data: { status: string } }).data.status).toBe(
			PaymentIntentStatus.FAILED,
		);
	});

	test("does nothing for an indeterminate state", async () => {
		const outcome = await sweepIntent(intent, {
			provider: providerWithStatus(null),
			internalAdapter: { updatePaymentIntentStatusIfCurrent: async () => null },
		});
		expect(outcome).toEqual({
			polled: true,
			action: "none",
			transitioned: false,
		});
	});

	test("skips when the provider cannot query status", async () => {
		const provider = providerWithStatus(TransactionStatus.COMPLETED);
		provider.queryStatus = undefined;
		const outcome = await sweepIntent(intent, {
			provider,
			internalAdapter: { updatePaymentIntentStatusIfCurrent: async () => null },
		});
		expect(outcome).toEqual({ polled: false, reason: "unsupported" });
	});

	test("skips when the intent has no provider reference", async () => {
		const outcome = await sweepIntent(
			{ id: "pi_1", provider_transaction_id: null },
			{
				provider: providerWithStatus(TransactionStatus.COMPLETED),
				internalAdapter: {
					updatePaymentIntentStatusIfCurrent: async () => null,
				},
			},
		);
		expect(outcome).toEqual({ polled: false, reason: "no_reference" });
	});
});

describe("reconcileStaleRefund", () => {
	test("initiates a status query and marks reconciliation — never terminalizes by age", async () => {
		let queried = false;
		let marked = false;
		const outcome = await reconcileStaleRefund(
			{ id: "re_1" },
			{
				queryReversalStatus: async () => {
					queried = true;
				},
				markReconciliationPending: async () => {
					marked = true;
				},
			},
		);
		expect(queried).toBe(true);
		expect(marked).toBe(true);
		expect(outcome).toEqual({ action: "status_query_initiated" });
	});

	test("still surfaces the refund (marks pending) when the status query fails, and never throws", async () => {
		let marked = false;
		const outcome = await reconcileStaleRefund(
			{ id: "re_2" },
			{
				queryReversalStatus: async () => {
					throw new Error("provider unreachable");
				},
				markReconciliationPending: async () => {
					marked = true;
				},
				logger: { warn: () => {} },
			},
		);
		// The refund is NOT failed by age: it's surfaced for reconciliation.
		expect(marked).toBe(true);
		expect(outcome).toEqual({ action: "status_query_failed" });
	});
});
