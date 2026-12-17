import { describe, expect, test } from "vitest";

import { createBillingThresholds } from "@/core/db/adapters/internal/billing-thresholds";
import type { ModelMap, ModelName } from "@/core/db/hooks";
import { partialFake } from "@/test-support/partial-fake";

const PERIOD_START = new Date("2030-01-01T00:00:00Z");

const thresholdsWithEarlierDiscount = (takenOnThresholdInvoice: number) => {
	const rowsByModel = {
		invoices: [
			partialFake<ModelMap["invoices"]["select"]>({
				id: "inv_threshold_1",
				subscription_id: "sub_1",
				billing_reason: "THRESHOLD",
				status: "OPEN",
				period_start: PERIOD_START,
				period_end: new Date("2030-02-01T00:00:00Z"),
			}),
		],
		invoice_line_items: [
			partialFake<ModelMap["invoice_line_items"]["select"]>({
				id: 1,
				invoice_id: "inv_threshold_1",
				discount_id: "di_1",
				discount_amount: takenOnThresholdInvoice,
				period_start: PERIOD_START,
			}),
		],
	};
	const findMany = async <M extends ModelName>(
		model: M,
	): Promise<Array<ModelMap[M]["select"]>> => {
		if (model === "invoices") {
			// SAFETY: model === "invoices" selects rows matching ModelMap["invoices"]["select"].
			return rowsByModel.invoices as Array<ModelMap[M]["select"]>;
		}
		if (model === "invoice_line_items") {
			// SAFETY: model === "invoice_line_items" selects rows matching ModelMap["invoice_line_items"]["select"].
			return rowsByModel.invoice_line_items as Array<ModelMap[M]["select"]>;
		}
		return [];
	};
	return createBillingThresholds({
		findMany,
		findOne: async () => null,
	});
};

describe("billing threshold discount allowance", () => {
	test("a FIXED_AMOUNT discount with maximum_discount_amount 0 gives no more discount once a threshold invoice in the period took its full value", async () => {
		const thresholds = thresholdsWithEarlierDiscount(10_000);

		const discount = await thresholds.periodDiscountAmount(
			"sub_1",
			PERIOD_START,
			{
				id: "di_1",
				type: "FIXED_AMOUNT",
				value: 10_000,
				maximum_discount_amount: 0,
			},
			10_000,
		);

		expect(discount).toBe(0);
	});

	test("a FIXED_AMOUNT discount with a non-zero maximum_discount_amount gives no more discount once a threshold invoice took it", async () => {
		const thresholds = thresholdsWithEarlierDiscount(10_000);

		const discount = await thresholds.periodDiscountAmount(
			"sub_1",
			PERIOD_START,
			{
				id: "di_1",
				type: "FIXED_AMOUNT",
				value: 10_000,
				maximum_discount_amount: 50_000,
			},
			10_000,
		);

		expect(discount).toBe(0);
	});
});
