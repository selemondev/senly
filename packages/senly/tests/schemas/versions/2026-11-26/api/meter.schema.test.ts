import { Currency, Model, Price, UsageAggregation } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	meterCreateSchema,
	priceCreateSchema,
	usageEventCreateSchema,
} from "@/core/schemas/versions/2026-11-26/api/index";

const UUID = "01923f3a-7c2e-7000-8000-000000000001";

describe("metering schemas", () => {
	test("enforces aggregation-property rules", () => {
		expect(
			meterCreateSchema.safeParse({
				name: "Requests",
				slug: "requests",
				event_name: "request.completed",
				aggregation: UsageAggregation.COUNT,
			}).success,
		).toBe(true);
		expect(
			meterCreateSchema.safeParse({
				name: "Tokens",
				slug: "tokens",
				event_name: "tokens.used",
				aggregation: UsageAggregation.SUM,
			}).success,
		).toBe(false);
		expect(
			meterCreateSchema.safeParse({
				name: "Tokens",
				slug: "tokens",
				event_name: "tokens.used",
				aggregation: UsageAggregation.SUM,
				aggregation_property: "tokens",
			}).success,
		).toBe(true);
	});

	test("requires meter identity and billing cadence for metered prices", () => {
		const base = {
			product_id: `prod_${UUID}`,
			unit_amount: 10,
			currency: Currency.KES,
			pricing_model: Model.PER_UNIT,
			billing_interval: "MONTH" as const,
			billing_interval_count: 1,
			usage_aggregation: UsageAggregation.SUM,
		};
		expect(
			priceCreateSchema.safeParse({ ...base, type: Price.METERED }).success,
		).toBe(false);
		expect(
			priceCreateSchema.safeParse({
				...base,
				type: Price.METERED,
				meter_id: `mtr_${UUID}`,
			}).success,
		).toBe(true);
		expect(
			priceCreateSchema.safeParse({
				product_id: `prod_${UUID}`,
				meter_id: `mtr_${UUID}`,
				unit_amount: 10,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: UsageAggregation.SUM,
			}).success,
		).toBe(false);
		expect(
			priceCreateSchema.safeParse({
				...base,
				type: Price.RECURRING,
				meter_id: `mtr_${UUID}`,
			}).success,
		).toBe(false);
	});

	test("rejects usage_aggregation on FLAT or PACKAGE prices and recurring fields on ONE_TIME prices", () => {
		expect(
			priceCreateSchema.safeParse({
				product_id: `prod_${UUID}`,
				unit_amount: 1000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				pricing_model: Model.FLAT,
				usage_aggregation: UsageAggregation.AVG,
			}).success,
		).toBe(false);

		expect(
			priceCreateSchema.safeParse({
				product_id: `prod_${UUID}`,
				unit_amount: 1000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				pricing_model: Model.PACKAGE,
				transform_quantity: { divide_by: 10, round: "up" },
				usage_aggregation: UsageAggregation.SUM,
			}).success,
		).toBe(false);

		expect(
			priceCreateSchema.safeParse({
				product_id: `prod_${UUID}`,
				unit_amount: 1000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				pricing_model: Model.FLAT,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}).success,
		).toBe(false);

		expect(
			priceCreateSchema.safeParse({
				product_id: `prod_${UUID}`,
				unit_amount: 1000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				pricing_model: Model.FLAT,
				trial_period_days: 7,
			}).success,
		).toBe(false);
	});

	test("defaults event properties and leaves a missing timestamp to the route's clock", () => {
		const parsed = usageEventCreateSchema.parse({
			external_customer_id: "customer-1",
			event_name: "request.completed",
			idempotency_key: "event-1",
		});
		expect(parsed.properties).toEqual({});
		expect(parsed.timestamp).toBeUndefined();
	});
});
