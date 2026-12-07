import { describe, expect, test } from "vitest";

import {
	subscriptionSeatAssignSchema,
	subscriptionSeatListSchema,
	subscriptionSeatResponseSchema,
} from "@/core/schemas/versions/2026-11-26/api/index";

const UUID = "019f00c2-6b38-7e26-a5fa-d37dee993ab5";

describe("subscription seat assign request validation", () => {
	test("accepts a minimal assign body", () => {
		const result = subscriptionSeatAssignSchema.safeParse({
			external_seat_id: "user_42",
		});
		expect(result.success).toBe(true);
	});

	test("accepts metadata as true JSON", () => {
		const result = subscriptionSeatAssignSchema.safeParse({
			external_seat_id: "user_42",
			metadata: { team: "growth", priority: 3 },
		});
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.metadata?.priority).toBe(3);
		}
	});

	test("rejects an empty external_seat_id", () => {
		expect(
			subscriptionSeatAssignSchema.safeParse({ external_seat_id: "" }).success,
		).toBe(false);
	});

	test("rejects an external_seat_id longer than 255 chars", () => {
		expect(
			subscriptionSeatAssignSchema.safeParse({
				external_seat_id: "x".repeat(256),
			}).success,
		).toBe(false);
	});
});

describe("subscription seat list request validation", () => {
	test("defaults limit to 10 and accepts a status filter", () => {
		const result = subscriptionSeatListSchema.safeParse({ status: "ASSIGNED" });
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.limit).toBe(10);
			expect(result.data.status).toBe("ASSIGNED");
		}
	});

	test("rejects an unknown status", () => {
		expect(
			subscriptionSeatListSchema.safeParse({ status: "PENDING" }).success,
		).toBe(false);
	});

	test("starting_after and ending_before are mutually exclusive", () => {
		expect(
			subscriptionSeatListSchema.safeParse({
				starting_after: `seat_${UUID}`,
				ending_before: `seat_${UUID}`,
			}).success,
		).toBe(false);
	});
});

describe("subscription seat response id prefixes", () => {
	const base = {
		object: "subscription_seat" as const,
		subscription_item_id: `si_${UUID}`,
		external_seat_id: "user_42",
		customer_id: null,
		status: "ASSIGNED" as const,
		assigned_at: 1_700_000_000,
		revoked_at: null,
		metadata: {},
		created_at: 1_700_000_000,
		updated_at: null,
	};

	test("seat id requires the seat_ prefix", () => {
		expect(
			subscriptionSeatResponseSchema.safeParse({ ...base, id: `seat_${UUID}` })
				.success,
		).toBe(true);

		expect(
			subscriptionSeatResponseSchema.safeParse({ ...base, id: UUID }).success,
		).toBe(false);
	});
});
