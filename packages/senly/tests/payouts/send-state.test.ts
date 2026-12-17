import { PayoutStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { SendStateUnreadableError } from "@/core/payments/send-state";
import {
	hasUnreadablePayoutState,
	isPayoutReconciliationPending,
	isPayoutStatusCheckDue,
	isPayoutUnsent,
	PAYOUT_REQUESTED_AT,
	payoutReconciliation,
	payoutSendState,
	payoutSendStateFields,
} from "@/core/payouts/send-state";
import type { PayoutRecord } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

// STRUCTURAL: tests pass both valid and intentionally malformed provider_metadata values to payoutSendState.
const payout = (
	status: PayoutStatus,
	conversationId: string | null,
	metadata: unknown,
): PayoutRecord =>
	partialFake<PayoutRecord>({
		status,
		conversation_id: conversationId,
		provider_metadata: metadata,
	});

const OUTCOME_UNKNOWN = { initiation_outcome: "unknown" };

describe("payoutSendState", () => {
	it.each([
		PayoutStatus.PENDING,
		PayoutStatus.SUCCEEDED,
		PayoutStatus.FAILED,
		PayoutStatus.CANCELED,
	])("is not_processing while the payout is %s", (status) => {
		expect(payoutSendState(payout(status, null, {}))).toBe("not_processing");
		expect(payoutSendState(payout(status, "AG_1", {}))).toBe("not_processing");
	});

	it("is unsent for a PROCESSING payout with no request mark and no conversation", () => {
		expect(payoutSendState(payout(PayoutStatus.PROCESSING, null, {}))).toBe(
			"unsent",
		);
		expect(payoutSendState(payout(PayoutStatus.PROCESSING, null, null))).toBe(
			"unsent",
		);
		expect(
			payoutSendState(
				payout(PayoutStatus.PROCESSING, null, { payout_attempts: 1 }),
			),
		).toBe("unsent");
	});

	it("is requested once the request timestamp is committed and nothing came back", () => {
		expect(
			payoutSendState(
				payout(PayoutStatus.PROCESSING, null, { [PAYOUT_REQUESTED_AT]: 1000 }),
			),
		).toBe("requested");
	});

	it("is outcome_unknown when the initiation outcome is unknown", () => {
		expect(
			payoutSendState(payout(PayoutStatus.PROCESSING, null, OUTCOME_UNKNOWN)),
		).toBe("outcome_unknown");
		expect(
			payoutSendState(
				payout(PayoutStatus.PROCESSING, null, {
					...OUTCOME_UNKNOWN,
					[PAYOUT_REQUESTED_AT]: 1000,
				}),
			),
		).toBe("outcome_unknown");
	});

	it("is acknowledged once the conversation id is stored", () => {
		expect(
			payoutSendState(
				payout(PayoutStatus.PROCESSING, "AG_1", { [PAYOUT_REQUESTED_AT]: 1 }),
			),
		).toBe("acknowledged");
		expect(
			payoutSendState(payout(PayoutStatus.PROCESSING, "AG_1", OUTCOME_UNKNOWN)),
		).toBe("acknowledged");
	});

	it("is reconciliation_pending when the reconciliation flag is set on an acknowledged payout", () => {
		expect(
			payoutSendState(
				payout(PayoutStatus.PROCESSING, "AG_1", {
					reconciliation: { pending: true },
				}),
			),
		).toBe("reconciliation_pending");
	});

	it("ignores a reconciliation block that is not pending", () => {
		expect(
			payoutSendState(
				payout(PayoutStatus.PROCESSING, "AG_1", {
					reconciliation: { pending: false, reason: "x" },
				}),
			),
		).toBe("acknowledged");
	});

	it("throws SendStateUnreadableError for an unreadable request timestamp", () => {
		const unreadable = payout(PayoutStatus.PROCESSING, null, {
			[PAYOUT_REQUESTED_AT]: "yesterday",
		});
		expect(() => payoutSendState(unreadable)).toThrow(SendStateUnreadableError);
		try {
			payoutSendState(unreadable);
		} catch (error) {
			expect(error).toBeInstanceOf(SendStateUnreadableError);
			if (!(error instanceof SendStateUnreadableError)) {
				throw new Error("expected SendStateUnreadableError");
			}
			expect(error.subject).toBe("payout");
			expect(error.fields).toEqual([PAYOUT_REQUESTED_AT]);
		}
	});

	it("throws for a non-integer attempt count and a non-object metadata", () => {
		expect(() =>
			payoutSendState(
				payout(PayoutStatus.PROCESSING, null, { payout_attempts: 1.5 }),
			),
		).toThrow(SendStateUnreadableError);
		expect(() =>
			payoutSendState(payout(PayoutStatus.PROCESSING, null, "garbage")),
		).toThrow(SendStateUnreadableError);
	});

	it("does not read the metadata of a payout that is not PROCESSING", () => {
		expect(
			payoutSendState(
				payout(PayoutStatus.FAILED, null, { payout_attempts: "x" }),
			),
		).toBe("not_processing");
	});
});

describe("payout send state fields", () => {
	it("reads the request timestamp and attempt count", () => {
		expect(
			payoutSendStateFields({
				provider_metadata: { [PAYOUT_REQUESTED_AT]: 5, payout_attempts: 2 },
			}),
		).toEqual({ [PAYOUT_REQUESTED_AT]: 5, payout_attempts: 2 });
		expect(payoutSendStateFields({ provider_metadata: null })).toEqual({});
	});

	it("reads the reconciliation block and tolerates a damaged one", () => {
		expect(
			payoutReconciliation({
				provider_metadata: { reconciliation: { pending: true, reason: "r" } },
			}),
		).toMatchObject({ pending: true, reason: "r" });
		expect(payoutReconciliation({ provider_metadata: {} })).toBeUndefined();
		expect(
			isPayoutReconciliationPending({
				provider_metadata: { reconciliation: "broken" },
			}),
		).toBe(false);
	});
});

describe("hasUnreadablePayoutState", () => {
	it("is true for unreadable fields and false for readable or empty metadata", () => {
		expect(
			hasUnreadablePayoutState({
				provider_metadata: { [PAYOUT_REQUESTED_AT]: "x" },
			}),
		).toBe(true);
		expect(hasUnreadablePayoutState({ provider_metadata: {} })).toBe(false);
		expect(hasUnreadablePayoutState({ provider_metadata: null })).toBe(false);
		expect(
			hasUnreadablePayoutState({
				provider_metadata: { [PAYOUT_REQUESTED_AT]: 1, payout_attempts: 1 },
			}),
		).toBe(false);
	});
});

describe("isPayoutUnsent", () => {
	it("is true only for a PROCESSING payout that was never requested", () => {
		expect(isPayoutUnsent(payout(PayoutStatus.PROCESSING, null, {}))).toBe(
			true,
		);
		expect(isPayoutUnsent(payout(PayoutStatus.PENDING, null, {}))).toBe(false);
		expect(
			isPayoutUnsent(
				payout(PayoutStatus.PROCESSING, null, { [PAYOUT_REQUESTED_AT]: 1 }),
			),
		).toBe(false);
	});
});

describe("isPayoutStatusCheckDue", () => {
	it("is due for an acknowledged payout and for an outcome_unknown payout", () => {
		expect(
			isPayoutStatusCheckDue(payout(PayoutStatus.PROCESSING, "AG_1", {})),
		).toBe(true);
		expect(
			isPayoutStatusCheckDue(
				payout(PayoutStatus.PROCESSING, null, OUTCOME_UNKNOWN),
			),
		).toBe(true);
	});

	it("is not due while the request is unsent or in flight", () => {
		expect(
			isPayoutStatusCheckDue(payout(PayoutStatus.PROCESSING, null, {})),
		).toBe(false);
		expect(
			isPayoutStatusCheckDue(
				payout(PayoutStatus.PROCESSING, null, { [PAYOUT_REQUESTED_AT]: 1 }),
			),
		).toBe(false);
	});

	it("is not due once reconciliation is pending", () => {
		expect(
			isPayoutStatusCheckDue(
				payout(PayoutStatus.PROCESSING, "AG_1", {
					reconciliation: { pending: true },
				}),
			),
		).toBe(false);
		expect(
			isPayoutStatusCheckDue(
				payout(PayoutStatus.PROCESSING, null, {
					...OUTCOME_UNKNOWN,
					reconciliation: { pending: true },
				}),
			),
		).toBe(false);
	});

	it("is not due for payouts outside PROCESSING", () => {
		for (const status of [
			PayoutStatus.PENDING,
			PayoutStatus.FAILED,
			PayoutStatus.SUCCEEDED,
			PayoutStatus.CANCELED,
		]) {
			expect(isPayoutStatusCheckDue(payout(status, "AG_1", {}))).toBe(false);
		}
	});

	it("is not due, without throwing, when the metadata is unreadable", () => {
		expect(
			isPayoutStatusCheckDue(
				payout(PayoutStatus.PROCESSING, null, { payout_attempts: "x" }),
			),
		).toBe(false);
	});
});
