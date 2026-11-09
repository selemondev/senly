import { refundReversalLifecycle } from "@senly/machines/refund_reversal/refund_reversal.transition.machine";
import { RefundStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	isRefundUnsent,
	refundProcessingAttempt,
	reversalSendState,
} from "@/core/payments/refund-reversal-claim";
import type { RefundResponse } from "@/core/schemas";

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
