import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)("POST /subscriptions on a shared meter", () => {
	let app: TestClockApp;

	beforeAll(async () => {
		app = await createTestClockApp();
	}, 120_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	test("a second subscription for the same customer on the same meter answers 409 METER_ALREADY_SUBSCRIBED", async () => {
		const adapter = app.context.internalAdapter;
		const suffix = randomUUID().slice(0, 8);
		const meter = await adapter.createMeter(
			meterCreateSchema.parse({
				name: `Calls ${suffix}`,
				slug: `calls_${suffix}`,
				event_name: `call.${suffix}`,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);
		const meteredPrice = async () =>
			adapter.createPrice(
				priceCreateSchema.parse({
					product_id: (
						await adapter.createProduct(
							productCreateRequestSchema.parse({
								name: `Calls plan ${randomUUID()}`,
								type: Product.SERVICE,
							}),
						)
					).id,
					meter_id: meter.id,
					unit_amount: 100,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		const customer = await adapter.createCustomer({
			email: `shared-meter-${suffix}@example.com`,
			first_name: "Akinyi",
			phone_number: "+254712345678",
		});
		const subscribe = async () =>
			app.request<{
				id?: string;
				error?: { code: string; type: string };
			}>("POST", "/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: (await meteredPrice()).id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

		const first = await subscribe();
		const second = await subscribe();

		expect(first.status, JSON.stringify(first.json)).toBe(201);
		expect(second.status).toBe(409);
		expect(second.json.error).toMatchObject({
			type: "invalid_request_error",
			code: "METER_ALREADY_SUBSCRIBED",
		});
	});
});
