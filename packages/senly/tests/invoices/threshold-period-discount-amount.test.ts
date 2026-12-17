import { describe, expect, test } from "vitest";

import { createBillingThresholds } from "@/core/db/adapters/internal/billing-thresholds";
import { partialFake } from "@/test-support/partial-fake";

const PERIOD_START = new Date("2030-01-01T00:00:00Z");
const PERIOD_END = new Date("2030-02-01T00:00:00Z");

type Line = { discount_id: string; discount_amount: number };
type LineRowValue = string | number | Date | undefined;
type Filter = { field: string; value: unknown; operator?: string };

const matches = (
	row: Record<string, LineRowValue>,
	filters: Filter[],
): boolean =>
	filters.every(({ field, value, operator }) => {
		if (operator === "in") {
			return Array.isArray(value) && value.includes(row[field]);
		}
		if (operator !== undefined && operator !== "eq") return true;
		const actual = row[field];
		return actual instanceof Date && value instanceof Date
			? actual.getTime() === value.getTime()
			: actual === value;
	});

const thresholdsWithLines = (lines: Line[], invoices = 1) => {
	const invoiceRows = Array.from({ length: invoices }, (_, index) => ({
		id: `inv_${index}`,
		subscription_id: "sub_1",
		billing_reason: "THRESHOLD",
		status: "OPEN",
		period_start: PERIOD_START,
		period_end: PERIOD_END,
	}));
	const lineRows = lines.map((line, index) => ({
		id: index,
		invoice_id: invoiceRows[index % invoices]?.id,
		period_start: PERIOD_START,
		...line,
	}));
	const findMany = async (model: string, where: Filter[] = []) => {
		if (model === "invoices") return invoiceRows;
		if (model === "invoice_line_items") {
			return lineRows.filter((row) => matches(row, where));
		}
		return [];
	};
	return createBillingThresholds(
		partialFake<Parameters<typeof createBillingThresholds>[0]>({
			findMany,
			findOne: async () => null,
		}),
	);
};

const percentage = (maximum: number | null) => ({
	id: "di_1",
	type: "PERCENTAGE",
	value: 10,
	maximum_discount_amount: maximum,
});

const fixed = (value: number, maximum: number | null) => ({
	id: "di_1",
	type: "FIXED_AMOUNT",
	value,
	maximum_discount_amount: maximum,
});

const periodDiscount = (
	lines: Line[],
	discount: ReturnType<typeof percentage>,
	amount: number,
) =>
	thresholdsWithLines(lines).periodDiscountAmount(
		"sub_1",
		PERIOD_START,
		discount,
		amount,
	);

describe("periodDiscountAmount", () => {
	test("a percentage discount with no maximum has no allowance and passes the amount through, even after earlier threshold discounts", async () => {
		const lines = [{ discount_id: "di_1", discount_amount: 9_000 }];

		expect(await periodDiscount(lines, percentage(null), 4_000)).toBe(4_000);
		expect(await periodDiscount(lines, percentage(0), 4_000)).toBe(4_000);
	});

	test("a percentage discount with a maximum allows the maximum minus what threshold invoices in the period already took", async () => {
		const lines = [
			{ discount_id: "di_1", discount_amount: 2_000 },
			{ discount_id: "di_1", discount_amount: 1_500 },
		];

		expect(await periodDiscount(lines, percentage(5_000), 4_000)).toBe(1_500);
		expect(await periodDiscount(lines, percentage(5_000), 1_000)).toBe(1_000);
	});

	test("a fixed discount allows its value minus what was taken, and its maximum when the maximum is lower than the value", async () => {
		const taken = [{ discount_id: "di_1", discount_amount: 4_000 }];

		expect(await periodDiscount(taken, fixed(10_000, null), 8_000)).toBe(6_000);
		expect(await periodDiscount([], fixed(10_000, 3_000), 8_000)).toBe(3_000);
		expect(await periodDiscount(taken, fixed(10_000, 3_000), 8_000)).toBe(0);
	});

	test("an empty period allows the whole allowance and an amount below it passes through", async () => {
		expect(await periodDiscount([], fixed(10_000, null), 25_000)).toBe(10_000);
		expect(await periodDiscount([], fixed(10_000, null), 2_500)).toBe(2_500);
	});

	test("a discount already taken past its allowance gives 0, never a negative amount", async () => {
		const over = [{ discount_id: "di_1", discount_amount: 12_000 }];

		expect(await periodDiscount(over, fixed(10_000, null), 5_000)).toBe(0);
	});

	test("an amount of 0 or less is returned untouched", async () => {
		expect(await periodDiscount([], fixed(10_000, null), 0)).toBe(0);
		expect(await periodDiscount([], fixed(10_000, null), -300)).toBe(-300);
	});

	test("ignores discount taken under another discount id and sums discount across several threshold invoices", async () => {
		const lines = [
			{ discount_id: "di_other", discount_amount: 9_000 },
			{ discount_id: "di_1", discount_amount: 1_000 },
			{ discount_id: "di_1", discount_amount: 2_000 },
		];
		const thresholds = thresholdsWithLines(lines, 2);

		expect(
			await thresholds.periodDiscountAmount(
				"sub_1",
				PERIOD_START,
				fixed(10_000, null),
				20_000,
			),
		).toBe(7_000);
	});
});
