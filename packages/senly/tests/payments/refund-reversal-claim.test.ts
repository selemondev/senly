import { refundReversalLifecycle } from "@senly/machines/refund_reversal/refund_reversal.transition.machine";
import { RefundStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	claimReversalRequest,
	isRefundUnsent,
	markReversalResultNotReceived,
	refundProcessingAttempt,
	reversalSendState,
} from "@/core/payments/refund-reversal-claim";
import type { RefundResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

const refund = (overrides: Partial<RefundResponse>) =>
	({
		id: "re_1",
		status: RefundStatus.PROCESSING,
		provider_reference: null,
		provider_metadata: null,
		...overrides,
	}) as RefundResponse;

describe("unsent refunds", () => {
	test.each([
		["a PROCESSING refund with no metadata", refund({}), true],
		[
			"a refund whose reversal request is recorded",
			refund({ provider_metadata: { reversal_requested_at_ms: 1 } }),
			false,
		],
		[
			"a refund with an OriginatorConversationID",
			refund({ provider_reference: "oc_1" }),
			false,
		],
		[
			"a refund waiting for its M-PESA receipt",
			refund({ provider_metadata: { awaiting_receipt: true } }),
			false,
		],
		["a PENDING refund", refund({ status: RefundStatus.PENDING }), false],
	])("%s", (_, input, unsent) => {
		expect(isRefundUnsent(input)).toBe(unsent);
	});

	test("the processing attempt defaults to 1 and reads the stored attempt", () => {
		expect(refundProcessingAttempt(refund({}))).toBe(1);
		expect(
			refundProcessingAttempt(
				refund({ provider_metadata: { processing_attempt: 3 } }),
			),
		).toBe(3);
	});
});

describe("reversal send state", () => {
	test.each([
		["not_processing", refund({ status: RefundStatus.FAILED })],
		["unsent", refund({})],
		[
			"awaiting_receipt",
			refund({ provider_metadata: { awaiting_receipt: true } }),
		],
		[
			"requested",
			refund({ provider_metadata: { reversal_requested_at_ms: 1 } }),
		],
		[
			"outcome_unknown",
			refund({
				provider_metadata: {
					reversal_requested_at_ms: 1,
					initiation_outcome: "unknown",
				},
			}),
		],
		[
			"unconfirmed",
			refund({
				provider_metadata: { reversal_requested_at_ms: 1 },
				last_error: { code: "reversal_unconfirmed" } as never,
			}),
		],
		[
			"acknowledged",
			refund({
				provider_reference: "oc_1",
				provider_metadata: { reversal_requested_at_ms: 1 },
			}),
		],
		[
			"reconciliation_pending",
			refund({
				provider_reference: "oc_1",
				provider_metadata: { reconciliation: { pending: true } },
			}),
		],
		[
			"claimed_by_another_refund",
			refund({
				provider_reference: "oc_1",
				provider_metadata: { conflicting_refund_id: "re_2" },
			}),
		],
	] as const)("reads %s", (state, input) => {
		expect(reversalSendState(input)).toBe(state);
	});

	test("failUnsentRefund's unsent-only guard is a subset of FAIL_UNSENT's sources", () => {
		expect(refundReversalLifecycle.sources({ type: "FAIL_UNSENT" })).toContain(
			"unsent",
		);
	});
});

describe("reversal writes refused by the send state", () => {
	const lockedRefund = (stored: RefundResponse) => {
		const writes: Array<Record<string, unknown>> = [];
		const internalAdapter = {
			lockRefund: async () => stored,
			updateRefund: async (_id: string, data: Record<string, unknown>) => {
				writes.push(data);
				return { ...stored, ...data };
			},
		} as unknown as InternalAdapter;
		const adapter = {
			transaction: async (fn: (trx: unknown) => unknown) => fn({}),
		} as unknown as DBAdapter;
		return { writes, internalAdapter, adapter };
	};

	test("a refund that already has a reversal reference is never claimed for a second request", async () => {
		const { writes, internalAdapter, adapter } = lockedRefund(
			refund({ provider_reference: "oc_1", provider_metadata: {} }),
		);

		const claimed = await claimReversalRequest(
			adapter,
			internalAdapter,
			"re_1",
		);

		expect({ claimed, writes }).toEqual({ claimed: null, writes: [] });
	});

	test("a refund with no reversal reference gets no result-not-received flag", async () => {
		const { writes, internalAdapter, adapter } = lockedRefund(
			refund({ provider_metadata: { reversal_requested_at_ms: 1 } }),
		);

		const flagged = await markReversalResultNotReceived(
			adapter,
			internalAdapter,
			"re_1",
			true,
		);

		expect({ flagged, writes }).toEqual({ flagged: false, writes: [] });
	});
});
