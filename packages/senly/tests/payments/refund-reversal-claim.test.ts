import { providerRequestLifecycle } from "@senly/machines";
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
import { currentReversalRequest } from "@/core/payments/reversal-requests";
import { SendStateUnreadableError } from "@/core/payments/send-state";
import type { RefundResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter, DBTransactionAdapter } from "@/core/types/db/adapter";
import { type Fake, partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

type RefundUpdate = Parameters<InternalAdapter["updateRefund"]>[1];

const refund = (overrides: Fake<RefundResponse>) =>
	partialFake<RefundResponse>({
		id: "re_1",
		status: RefundStatus.PROCESSING,
		provider_reference: null,
		provider_metadata: null,
		...overrides,
	});

const applyRefundUpdate = (
	current: RefundResponse,
	data: RefundUpdate,
): RefundResponse =>
	// SAFETY: updateRefund patches RefundResponse-compatible fields onto the stored refund.
	({ ...current, ...data }) as RefundResponse;

const fakeTransactionAdapter = () =>
	partialFake<DBAdapter>({
		transaction: async (fn) => fn(partialFake<DBTransactionAdapter>({})),
	});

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
				last_error: { code: "reversal_unconfirmed" },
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

	test("failUnsentRefund's unsent-only guard matches provider_request EXHAUST sources", () => {
		expect(providerRequestLifecycle.sources({ type: "EXHAUST" })).toContain(
			"not_sent",
		);
	});
});

describe("reversal writes refused by the send state", () => {
	const lockedRefund = (stored: RefundResponse) => {
		const writes: RefundUpdate[] = [];
		const internalAdapter = partialFake<InternalAdapter>({
			lockRefund: async () => stored,
			updateRefund: async (_id, data) => {
				writes.push(data);
				return applyRefundUpdate(stored, data);
			},
		});
		const adapter = fakeTransactionAdapter();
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
			const writes: RefundUpdate[] = [];
			const stored = refund({ provider_metadata: { [field]: value } });
			const internalAdapter = partialFake<InternalAdapter>({
				lockRefund: async () => stored,
				updateRefund: async (_id, data) => {
					writes.push(data);
					return applyRefundUpdate(stored, data);
				},
			});
			const adapter = fakeTransactionAdapter();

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
		const writes: RefundUpdate[] = [];
		let stored = refund({
			provider: "DARAJA",
			provider_metadata: { awaiting_receipt: "true" },
		});
		const internalAdapter = partialFake<InternalAdapter>({
			lockRefund: async () => stored,
			updateRefund: async (_id, data) => {
				writes.push(data);
				stored = applyRefundUpdate(stored, data);
				return stored;
			},
		});
		const adapter = fakeTransactionAdapter();
		const errors: string[] = [];
		const context = partialFake<PaymentContext>({
			logger: partialFake<PaymentContext["logger"]>({
				error: (message) => {
					errors.push(message instanceof Error ? message.message : message);
				},
			}),
			paymentRegistry: createTestPaymentRegistry(),
		});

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

	test("a legacy result code cannot release an acknowledged refund without confirmed failure", () => {
		const metadata = {
			originator_conversation_id: "oc_1",
			reversal_result_code: "R000001",
		};
		const failed = refund({
			status: RefundStatus.FAILED,
			provider_metadata: metadata,
		});
		expect(holdsRefundableAmount(failed)).toBe(true);
		expect(
			holdsRefundableAmount(
				refund({
					status: RefundStatus.FAILED,
					provider_metadata: {
						...metadata,
						reversal_failure_confirmed_at_ms: 1,
					},
				}),
			),
		).toBe(false);
	});

	test("an unreadable FAILED sibling still holds its refundable amount", async () => {
		const sibling = refund({
			id: "re_a",
			status: RefundStatus.FAILED,
			amount: 600,
			provider_metadata: { reversal_requested_at_ms: "soon" },
		});
		const internalAdapter = partialFake<InternalAdapter>({
			findRefundsByPaymentIntent: async () => [
				sibling,
				refund({ id: "re_b", status: RefundStatus.SUCCEEDED, amount: 300 }),
			],
		});

		expect(holdsRefundableAmount(sibling)).toBe(true);
		expect(await sumRefundAmountHeld(internalAdapter, "pi_1")).toBe(900);
	});
});
