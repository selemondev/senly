import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema } from "@/core/schemas";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

type ErrorBody = {
	error: {
		code: string;
		type: string;
		context?: { price_id?: string; meter_id?: string };
	};
};
type Subscription = {
	id: string;
	items: { id: string; price: { id: string } }[];
};

describe.skipIf(unavailable !== null)(
	"POST /usage_records on a METERED price (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let clockId: string;
		let phone = 254708200000;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
			clockId = (
				await app.clock("usage records", new Date("2030-01-01T00:00:00Z"))
			).id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const subscribedItem = async (priceId: string) => {
			phone += 1;
			const buyer = await app.customer(clockId, String(phone));
			const result = await app.request<Subscription>("POST", "/subscriptions", {
				customer_id: buyer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 30,
			});
			expect(result.status, JSON.stringify(result.json)).toBe(201);
			await app.database.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[stripPrefix(result.json.id)],
			);
			const [item] = result.json.items;
			if (!item) throw new Error("The subscription has no item");
			return item.id;
		};

		const report = (itemId: string) =>
			app.request<ErrorBody>("POST", "/usage_records", {
				subscription_item_id: itemId,
				quantity: 5,
				idempotency_key: uuidv7(),
			});

		const storedRecords = async (itemId: string) => {
			const { rows } = await app.database.pool.query<{ total: string }>(
				"select count(*) as total from usage_records where subscription_item_id = $1",
				[stripPrefix(itemId)],
			);
			return Number(rows[0]?.total);
		};

		test("a METERED PER_UNIT price answers 400 USAGE_RECORD_ON_METERED_PRICE with the price and meter, and writes no record", async () => {
			const meter = await seeds.seedMeter();
			const price = await seeds.seedMeteredPrice(meter.id, 100);
			const itemId = await subscribedItem(price.id);

			const result = await report(itemId);

			expect(result.status, JSON.stringify(result.json)).toBe(400);
			expect(result.json.error).toMatchObject({
				type: "invalid_request_error",
				code: "USAGE_RECORD_ON_METERED_PRICE",
				context: { price_id: price.id, meter_id: meter.id },
			});
			expect(await storedRecords(itemId)).toBe(0);
		}, 60_000);

		test("a METERED TIERED price answers the same code", async () => {
			const meter = await seeds.seedMeter();
			const tiered = await app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: (await seeds.seedProduct()).id,
					meter_id: meter.id,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.TIERED,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			await app.context.internalAdapter.createPriceTiers(tiered.id, [
				{ up_to: null, unit_amount: 10, flat_amount: 0 },
			]);
			const itemId = await subscribedItem(tiered.id);

			const result = await report(itemId);

			expect(result.status, JSON.stringify(result.json)).toBe(400);
			expect(result.json.error.code).toBe("USAGE_RECORD_ON_METERED_PRICE");
			expect(await storedRecords(itemId)).toBe(0);
		}, 60_000);

		test("a licensed PER_UNIT price still answers NOT_USAGE_BASED, and a licensed TIERED price accepts the record", async () => {
			const licensed = await seeds.seedLicensedPrice();
			const tiered = await seeds.seedTieredPrice();
			const licensedItem = await subscribedItem(licensed.id);
			const tieredItem = await subscribedItem(tiered.id);

			const refused = await report(licensedItem);
			const accepted = await report(tieredItem);

			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error.code).toBe("NOT_USAGE_BASED");
			expect(accepted.status, JSON.stringify(accepted.json)).toBe(201);
			expect(await storedRecords(licensedItem)).toBe(0);
			expect(await storedRecords(tieredItem)).toBe(1);
		}, 60_000);
	},
);
