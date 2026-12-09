import { randomUUID } from "node:crypto";

import { Currency, Price, Product, UsageAggregation } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

type ErrorBody = {
	error: { code: string; type: string; param?: string };
};

describe.skipIf(unavailable !== null)(
	"unique-count meters and usage aggregations over the API (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const sendEvent = (
			externalId: string,
			eventName: string,
			properties: JsonObject,
		) =>
			app.request<ErrorBody & { id?: string }>("POST", "/meter_events", {
				external_customer_id: externalId,
				event_name: eventName,
				properties,
				idempotency_key: randomUUID(),
			});

		test.each([
			{ value: "visitor-17", status: 201 },
			{ value: 42, status: 201 },
			{ value: 1.5, status: 400 },
			{ value: true, status: 400 },
			{ value: null, status: 400 },
			{ value: { id: 1 }, status: 400 },
		])(
			"an event with user $value on a UNIQUE_COUNT meter answers $status",
			async ({ value, status }) => {
				const meter = await seeds.seedMeter(
					UsageAggregation.UNIQUE_COUNT,
					"user",
				);
				const customer = await seeds.seedCustomer();

				const result = await sendEvent(
					customer.external_id!,
					meter.event_name,
					{
						user: value,
					},
				);

				expect(result.status, JSON.stringify(result.json)).toBe(status);
				if (status === 400) {
					expect(result.json.error.code).toBe("INVALID_METER_PROPERTY");
				}
			},
			60_000,
		);

		test("an event without the counted property is refused on a UNIQUE_COUNT meter", async () => {
			const meter = await seeds.seedMeter(
				UsageAggregation.UNIQUE_COUNT,
				"user",
			);
			const customer = await seeds.seedCustomer();

			const result = await sendEvent(customer.external_id!, meter.event_name, {
				other: "x",
			});

			expect(result.status, JSON.stringify(result.json)).toBe(400);
			expect(result.json.error.code).toBe("INVALID_METER_PROPERTY");
		}, 60_000);

		test("a UNIQUE_COUNT price without a meter answers 400 USAGE_AGGREGATION_NEEDS_METER naming usage_aggregation", async () => {
			const product = await seeds.seedProduct();

			const result = await app.request<ErrorBody>("POST", "/prices", {
				product_id: product.id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: "TIERED",
				usage_aggregation: UsageAggregation.UNIQUE_COUNT,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});

			expect(result.status, JSON.stringify(result.json)).toBe(400);
			expect(result.json.error).toMatchObject({
				type: "invalid_request_error",
				code: "USAGE_AGGREGATION_NEEDS_METER",
				param: "usage_aggregation",
			});
		}, 60_000);

		test("a product's default price with UNIQUE_COUNT and no meter names default_price_data.usage_aggregation", async () => {
			const result = await app.request<ErrorBody>("POST", "/products", {
				name: `Unique plan ${randomUUID()}`,
				type: Product.SERVICE,
				default_price_data: {
					unit_amount: 0,
					currency: Currency.KES,
					type: Price.RECURRING,
					pricing_model: "TIERED",
					usage_aggregation: UsageAggregation.UNIQUE_COUNT,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				},
			});

			expect(result.status, JSON.stringify(result.json)).toBe(400);
			expect(result.json.error).toMatchObject({
				code: "USAGE_AGGREGATION_NEEDS_METER",
				param: "default_price_data.usage_aggregation",
			});
		}, 60_000);

		test("a UNIQUE_COUNT price on a UNIQUE_COUNT meter is accepted", async () => {
			const meter = await seeds.seedMeter(
				UsageAggregation.UNIQUE_COUNT,
				"user",
			);
			const product = await seeds.seedProduct();

			const result = await app.request<{ id?: string }>("POST", "/prices", {
				product_id: product.id,
				meter_id: meter.id,
				unit_amount: 100,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: "PER_UNIT",
				usage_aggregation: UsageAggregation.UNIQUE_COUNT,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});

			expect(result.status, JSON.stringify(result.json)).toBe(201);
		}, 60_000);
	},
);
