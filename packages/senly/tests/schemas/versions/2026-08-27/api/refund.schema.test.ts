import { describe, expect, test } from "vitest";

import {
	computeRefundableAmount,
	refundCreateRequestSchema,
	refundListRequestSchema,
} from "@/core/schemas/versions/2026-08-27/api/index";

const PAYMENT_INTENT_ID = "pi_019f00c2-6b38-7e26-a5fa-d37dee993ab5";

describe("refund create request validation", () => {
	test("accepts a minimal body (payment_intent_id only)", () => {
		const result = refundCreateRequestSchema.safeParse({
			payment_intent_id: PAYMENT_INTENT_ID,
		});
		expect(result.success).toBe(true);
	});

	test("accepts amount, reason, description and metadata", () => {
		const result = refundCreateRequestSchema.safeParse({
			payment_intent_id: PAYMENT_INTENT_ID,
			amount: 5000,
			reason: "REQUESTED_BY_CUSTOMER",
			description: "duplicate charge",
			metadata: { ticket: "T-1" },
		});
		expect(result.success).toBe(true);
	});

	test("rejects a non-positive amount", () => {
		expect(
			refundCreateRequestSchema.safeParse({
				payment_intent_id: PAYMENT_INTENT_ID,
				amount: 0,
			}).success,
		).toBe(false);
	});

	test("rejects a non-integer amount", () => {
		expect(
			refundCreateRequestSchema.safeParse({
				payment_intent_id: PAYMENT_INTENT_ID,
				amount: 12.5,
			}).success,
		).toBe(false);
	});

	test("rejects an unknown reason", () => {
		expect(
			refundCreateRequestSchema.safeParse({
				payment_intent_id: PAYMENT_INTENT_ID,
				reason: "BECAUSE",
			}).success,
		).toBe(false);
	});

	test("rejects a payment_intent_id without the pi_ prefix", () => {
		expect(
			refundCreateRequestSchema.safeParse({
				payment_intent_id: "019f00c2-6b38-7e26-a5fa-d37dee993ab5",
			}).success,
		).toBe(false);
	});
});

describe("refund list request validation", () => {
	test("defaults limit to 10", () => {
		const result = refundListRequestSchema.safeParse({});
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.limit).toBe(10);
		}
	});

	test("rejects starting_after together with ending_before", () => {
		expect(
			refundListRequestSchema.safeParse({
				starting_after: "ref_019f00c2-6b38-7e26-a5fa-d37dee993ab5",
				ending_before: "ref_019f00c2-6b38-7e26-a5fa-d37dee993ac6",
			}).success,
		).toBe(false);
	});

	test("rejects an out-of-range limit", () => {
		expect(refundListRequestSchema.safeParse({ limit: 101 }).success).toBe(
			false,
		);
	});
});

describe("computeRefundableAmount", () => {
	test("full amount refundable when nothing consumed", () => {
		expect(computeRefundableAmount(10000, 0)).toBe(10000);
	});

	test("subtracts prior consuming refunds", () => {
		expect(computeRefundableAmount(10000, 3000)).toBe(7000);
	});

	test("never returns a negative balance", () => {
		expect(computeRefundableAmount(10000, 12000)).toBe(0);
	});

	test("fully consumed leaves nothing refundable", () => {
		expect(computeRefundableAmount(10000, 10000)).toBe(0);
	});
});
