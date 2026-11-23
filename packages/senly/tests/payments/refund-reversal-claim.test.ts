import { refundReversalLifecycle } from "@senly/machines/refund_reversal/refund_reversal.transition.machine";
import { RefundStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	claimReversalRequest,
	holdRefundSendState,
	holdsRefundableAmount,
	holdsReversalClaim,
	isRefundUnsent,
	markReversalResultNotReceived,
	refundProcessingAttempt,
	reversalSendState,
	sumRefundAmountHeld,
} from "@/core/payments/refund-reversal-claim";
import { SendStateUnreadableError } from "@/core/payments/send-state";
import { currentReversalRequest } from "@/core/providers/daraja/reversal-requests";
import type { RefundResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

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

describe("unreadable reversal send state", () => {
	const CORRUPT = [
		["originator_conversation_id", 7],
		["originator_conversation_id", ""],
		["reversal_requested_at_ms", "1700000000000"],
		["awaiting_receipt", "true"],
		["processing_attempt", "2"],
		["processing_attempt", 0],
		["reversal_attempts", "1"],
	] as const;

	test.each(CORRUPT)(
		"a %s of %j makes the current request throw",
		(field, value) => {
			expect(() =>
				currentReversalRequest({ provider_metadata: { [field]: value } }),
			).toThrow(SendStateUnreadableError);
		},
	);

	test.each(CORRUPT)(
		"a %s of %j makes the send state throw",
		(field, value) => {
			expect(() =>
				reversalSendState(refund({ provider_metadata: { [field]: value } })),
			).toThrow(SendStateUnreadableError);
		},
	);

	test.each(CORRUPT)(
		"a %s of %j refuses the claim and writes nothing",
		async (field, value) => {
			const writes: Array<Record<string, unknown>> = [];
			const stored = refund({ provider_metadata: { [field]: value } });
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

			await expect(
				claimReversalRequest(adapter, internalAdapter, "re_1"),
			).rejects.toThrow(SendStateUnreadableError);
			expect(writes).toEqual([]);
		},
	);

	test.each([
		["null metadata", null],
		["empty metadata", {}],
		[
			"metadata without send-state fields",
			{ reversal_ack: { response_code: "0" } },
		],
	])("%s reads as never requested", (_, provider_metadata) => {
		expect(currentReversalRequest({ provider_metadata })).toBeNull();
		expect(reversalSendState(refund({ provider_metadata }))).toBe("unsent");
		expect(isRefundUnsent(refund({ provider_metadata }))).toBe(true);
		expect(refundProcessingAttempt(refund({ provider_metadata }))).toBe(1);
	});

	test("metadata that is not an object throws", () => {
		expect(() =>
			currentReversalRequest({ provider_metadata: "requested" }),
		).toThrow(SendStateUnreadableError);
	});

	test("a refund with an unreadable send state is held with a visible error, once", async () => {
		const writes: Array<Record<string, unknown>> = [];
		let stored = refund({
			provider: "DARAJA",
			provider_metadata: { awaiting_receipt: "true" },
		});
		const internalAdapter = {
			lockRefund: async () => stored,
			updateRefund: async (_id: string, data: Record<string, unknown>) => {
				writes.push(data);
				stored = { ...stored, ...data } as RefundResponse;
				return stored;
			},
		} as unknown as InternalAdapter;
		const adapter = {
			transaction: async (fn: (trx: unknown) => unknown) => fn({}),
		} as unknown as DBAdapter;
		const errors: string[] = [];
		const context = {
			logger: { error: (message: string) => errors.push(message) },
			paymentRegistry: createTestPaymentRegistry(),
		} as never;

		const first = await holdRefundSendState(
			context,
			internalAdapter,
			adapter,
			"re_1",
		);
		const second = await holdRefundSendState(
			context,
			internalAdapter,
			adapter,
			"re_1",
		);

		expect({
			first,
			second,
			writes: writes.length,
			code: stored.last_error?.code,
			status: stored.status,
			errors: errors.length,
		}).toEqual({
			first: true,
			second: false,
			writes: 1,
			code: "send_state_unreadable",
			status: RefundStatus.PROCESSING,
			errors: 1,
		});
	});

	test.each([
		[RefundStatus.PROCESSING, true],
		[RefundStatus.FAILED, true],
		[RefundStatus.CANCELED, false],
		[RefundStatus.SUCCEEDED, false],
	])(
		"a %s sibling with an unreadable send state holds the claim: %s",
		(status, holds) => {
			const sibling = refund({
				status,
				provider_metadata: { awaiting_receipt: "true" },
			});

			expect(holdsReversalClaim(sibling)).toBe(holds);
		},
	);

	test("an unreadable FAILED sibling still holds its refundable amount", async () => {
		const sibling = refund({
			id: "re_a",
			status: RefundStatus.FAILED,
			amount: 600,
			provider_metadata: { reversal_requested_at_ms: "soon" },
		});
		const internalAdapter = {
			findRefundsByPaymentIntent: async () => [
				sibling,
				refund({ id: "re_b", status: RefundStatus.SUCCEEDED, amount: 300 }),
			],
		} as unknown as InternalAdapter;

		expect(holdsRefundableAmount(sibling)).toBe(true);
		expect(await sumRefundAmountHeld(internalAdapter, "pi_1")).toBe(900);
	});
});
