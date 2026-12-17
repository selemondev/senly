import { describe, expect, it } from "vitest";

import type { RefundTransferEvent } from "../../src/refund_transfer/refund_transfer.machine.js";
import {
	refundTransferLifecycle,
	transitionRefundTransfer,
} from "../../src/refund_transfer/refund_transfer.transition.machine.js";

const event = (type: RefundTransferEvent["type"]): RefundTransferEvent => ({
	type,
});

describe("refundTransferLifecycle", () => {
	it.each([
		["awaiting_approval", "APPROVE", "awaiting_transfer"],
		["awaiting_transfer", "ATTACH", "checking"],
		["checking", "VERIFY", "verified"],
		["checking", "REJECT", "rejected"],
		["checking", "MISS", "missing"],
		["rejected", "ATTACH", "checking"],
		["missing", "ATTACH", "checking"],
	] as const)("moves %s on %s to %s", (from, type, to) => {
		expect(transitionRefundTransfer(from, event(type))).toBe(to);
	});

	it.each([
		["awaiting_approval", "ATTACH", "REFUND_AWAITING_APPROVAL"],
		["checking", "ATTACH", "REFUND_ALREADY_PROCESSING"],
		["verified", "ATTACH", "REFUND_ALREADY_SUCCEEDED"],
		["awaiting_transfer", "APPROVE", "REFUND_NOT_AWAITING_APPROVAL"],
		["verified", "REJECT", "INVALID_STATUS_TRANSITION"],
	] as const)("refuses %s on %s with %s", (from, type, code) => {
		expect(() => transitionRefundTransfer(from, event(type))).toThrow(
			expect.objectContaining({ errorCode: code }),
		);
	});

	it("creates a refund transfer awaiting a transfer or awaiting approval", () => {
		expect(refundTransferLifecycle.graph().createdIn).toEqual([
			"awaiting_transfer",
			"awaiting_approval",
		]);
	});
});
