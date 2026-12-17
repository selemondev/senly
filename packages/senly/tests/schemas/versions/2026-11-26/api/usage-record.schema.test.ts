import { describe, expect, test } from "vitest";

import {
	usageEventCreateSchema,
	usageRecordCreateSchema,
	usageRecordListSchema,
} from "@/core/schemas/versions/2026-11-26/api/index";

const UUID = "01923f3a-7c2e-7000-8000-000000000001";

const record = (
	over: Partial<{
		quantity: number;
		idempotency_key: string;
		recorded_at: number;
	}>,
) =>
	usageRecordCreateSchema.safeParse({
		subscription_item_id: `si_${UUID}`,
		quantity: 1,
		idempotency_key: UUID,
		...over,
	});

const event = (over: Partial<{ quantity: number; idempotency_key: string }>) =>
	usageEventCreateSchema.safeParse({
		external_customer_id: "user_1",
		event_name: "request.completed",
		idempotency_key: "req_9f2c",
		...over,
	});

describe("usage record quantity", () => {
	test.each([0, 1, 2_147_483_647])("accepts %i", (quantity) => {
		expect(record({ quantity }).success).toBe(true);
	});

	test.each([-1, 2_147_483_648, 1.5])("refuses %s", (quantity) => {
		expect(record({ quantity }).success).toBe(false);
	});
});

describe("usage record recorded_at", () => {
	test.each([0, 1_893_456_000, 253_402_300_799])(
		"accepts %i",
		(recorded_at) => {
			expect(record({ recorded_at }).success).toBe(true);
		},
	);

	test.each([-1, -9e12, 253_402_300_800, 1.5])("refuses %s", (recorded_at) => {
		expect(record({ recorded_at }).success).toBe(false);
		expect(
			usageRecordListSchema.safeParse({ recorded_at_lte: recorded_at }).success,
		).toBe(false);
	});
});

describe("usage record idempotency key", () => {
	test("accepts a version 7 UUID", () => {
		expect(record({}).success).toBe(true);
	});

	test.each(["order-1042", "550e8400-e29b-41d4-a716-446655440000", ""])(
		"refuses %j with a message naming version 7",
		(idempotency_key) => {
			const result = record({ idempotency_key });
			expect(result.success).toBe(false);
			expect(result.error?.issues[0]?.message).toBe(
				"idempotency_key must be a version 7 UUID",
			);
		},
	);
});

describe("meter event idempotency key", () => {
	test.each(["a", "order-1042", "k".repeat(255)])(
		"accepts a key of %#",
		(idempotency_key) => {
			expect(event({ idempotency_key }).success).toBe(true);
		},
	);

	test.each(["", "k".repeat(256)])("refuses a key of %#", (idempotency_key) => {
		expect(event({ idempotency_key }).success).toBe(false);
	});
});
