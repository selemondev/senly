import { ApiError } from "@senly/errors";
import { CollectionMethod } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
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
		action?: string;
		agent?: { retry: string; needs_customer: boolean; instruction: string };
		context?: { meter_id?: string };
	};
};
type Subscription = {
	id: string;
	items: { id: string; price: { id: string }; quantity: number }[];
};

describe.skipIf(unavailable !== null)(
	"subscriptions and items on an inactive meter (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let clockId: string;
		let phone = 254708100000;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
			clockId = (
				await app.clock("inactive meters", new Date("2030-01-01T00:00:00Z"))
			).id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const customer = () => {
			phone += 1;
			return app.customer(clockId, String(phone));
		};

		const setActive = (meterId: string, active: boolean) =>
			app.database.pool.query("update meters set active = $2 where id = $1", [
				stripPrefix(meterId),
				active,
			]);

		const subscribeBody = (customerId: string, priceIds: string[]) => ({
			customer_id: customerId,
			items: priceIds.map((price_id) => ({ price_id, quantity: 1 })),
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 30,
		});

		const created = async (customerId: string, priceIds: string[]) => {
			const result = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				subscribeBody(customerId, priceIds),
			);
			expect(result.status, JSON.stringify(result.json)).toBe(201);
			return result.json;
		};

		const rowCount = async (sql: string, params: unknown[]) => {
			const { rows } = await app.database.pool.query<{ total: string }>(
				sql,
				params,
			);
			return Number(rows[0]?.total ?? 0);
		};

		const subscriptionRows = (customerId: string) =>
			rowCount(
				"select count(*) as total from subscriptions where customer_id = $1",
				[stripPrefix(customerId)],
			);

		const itemRows = (subscriptionId: string) =>
			rowCount(
				"select count(*) as total from subscription_items where subscription_id = $1",
				[stripPrefix(subscriptionId)],
			);

		const invoiceRows = (subscriptionId: string) =>
			rowCount(
				"select count(*) as total from invoices where subscription_id = $1",
				[stripPrefix(subscriptionId)],
			);

		const pendingProration = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{ total: string }>(
				"select pending_proration_adjustment as total from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			return Number(rows[0]?.total);
		};

		const retiredMeterPrice = async () => {
			const meter = await seeds.seedMeter();
			const price = await seeds.seedMeteredPrice(meter.id, 100);
			await setActive(meter.id, false);
			return { meter, price };
		};

		test("POST /subscriptions with a metered price on an inactive meter answers 409 METER_INACTIVE and creates no subscription", async () => {
			const { meter, price } = await retiredMeterPrice();
			const licensed = await seeds.seedLicensedPrice();
			const buyer = await customer();

			const alone = await app.request<ErrorBody>(
				"POST",
				"/subscriptions",
				subscribeBody(buyer.id, [price.id]),
			);
			const withLicensed = await app.request<ErrorBody>(
				"POST",
				"/subscriptions",
				subscribeBody(buyer.id, [licensed.id, price.id]),
			);

			for (const result of [alone, withLicensed]) {
				expect(result.status, JSON.stringify(result.json)).toBe(409);
				expect(result.json.error).toMatchObject({
					code: "METER_INACTIVE",
					context: { meter_id: meter.id },
					action: expect.stringContaining("context.meter_id"),
					agent: { retry: "none", needs_customer: false },
				});
			}
			expect(await subscriptionRows(buyer.id)).toBe(0);
		}, 60_000);

		test("the refusal stands with allowSharedMeterSubscriptions on", async () => {
			const { price } = await retiredMeterPrice();
			const shared = createInternalAdapter(app.database.adapter, {
				allowSharedMeterSubscriptions: true,
			});
			const buyer = await seeds.seedCustomer();

			let error: unknown;
			try {
				await shared.createSubscription({
					customer_id: buyer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 30,
					cancel_at_period_end: false,
				});
			} catch (thrown) {
				error = thrown;
			}

			expect(error).toBeInstanceOf(ApiError);
			expect(error).toMatchObject({
				statusCode: 409,
				errorCode: "METER_INACTIVE",
			});
			expect(await subscriptionRows(buyer.id)).toBe(0);
		}, 60_000);

		test("adding or switching an item to a price on an inactive meter answers 409 and writes no item and no proration", async () => {
			const { meter, price } = await retiredMeterPrice();
			const licensed = await seeds.seedLicensedPrice();
			const other = await seeds.seedLicensedPrice();
			const buyer = await customer();
			const subscription = await created(buyer.id, [licensed.id, other.id]);
			const target = subscription.items.find(
				(item) => item.price.id === other.id,
			);
			const itemsBefore = await itemRows(subscription.id);
			const invoicesBefore = await invoiceRows(subscription.id);

			const added = await app.request<ErrorBody>(
				"POST",
				"/subscription_items",
				{
					subscription_id: subscription.id,
					price_id: price.id,
					quantity: 1,
					proration_behavior: "ALWAYS_INVOICE",
				},
			);
			const switched = await app.request<ErrorBody>(
				"PUT",
				`/subscription_items/${target!.id}`,
				{ price_id: price.id, proration_behavior: "ALWAYS_INVOICE" },
			);

			for (const result of [added, switched]) {
				expect(result.status, JSON.stringify(result.json)).toBe(409);
				expect(result.json.error).toMatchObject({
					code: "METER_INACTIVE",
					context: { meter_id: meter.id },
				});
			}
			expect(await itemRows(subscription.id)).toBe(itemsBefore);
			expect(await invoiceRows(subscription.id)).toBe(invoicesBefore);
			expect(await pendingProration(subscription.id)).toBe(0);
		}, 60_000);

		test("a quantity change on an item already on an inactive meter succeeds", async () => {
			const meter = await seeds.seedMeter();
			const price = await seeds.seedMeteredPrice(meter.id, 100);
			const licensed = await seeds.seedLicensedPrice();
			const buyer = await customer();
			const subscription = await created(buyer.id, [licensed.id, price.id]);
			await setActive(meter.id, false);
			const onMeter = subscription.items.find(
				(item) => item.price.id === price.id,
			);

			const changed = await app.request<{ quantity: number }>(
				"PUT",
				`/subscription_items/${onMeter!.id}`,
				{ quantity: 2, proration_behavior: "NONE" },
			);

			expect(changed.status, JSON.stringify(changed.json)).toBe(200);
			expect(changed.json.quantity).toBe(2);
		}, 60_000);

		test("PUT /subscriptions/:id refuses adding a price on an inactive meter but keeps an existing item on one while another item is swapped or removed", async () => {
			const meter = await seeds.seedMeter();
			const price = await seeds.seedMeteredPrice(meter.id, 100);
			const licensed = await seeds.seedLicensedPrice();
			const replacement = await seeds.seedLicensedPrice();
			const retired = await retiredMeterPrice();
			const buyer = await customer();
			const subscription = await created(buyer.id, [licensed.id, price.id]);
			await setActive(meter.id, false);
			const update = (items: { price_id: string; quantity: number }[]) =>
				app.request<ErrorBody & Subscription>(
					"PUT",
					`/subscriptions/${subscription.id}`,
					{ items, proration_behavior: "NONE" },
				);

			const adding = await update([
				{ price_id: licensed.id, quantity: 1 },
				{ price_id: price.id, quantity: 1 },
				{ price_id: retired.price.id, quantity: 1 },
			]);
			const swapping = await update([
				{ price_id: replacement.id, quantity: 1 },
				{ price_id: price.id, quantity: 1 },
			]);
			const removing = await update([{ price_id: price.id, quantity: 1 }]);

			expect(adding.status, JSON.stringify(adding.json)).toBe(409);
			expect(adding.json.error).toMatchObject({
				code: "METER_INACTIVE",
				context: { meter_id: retired.meter.id },
			});
			expect(swapping.status, JSON.stringify(swapping.json)).toBe(200);
			expect(removing.status, JSON.stringify(removing.json)).toBe(200);
			expect(removing.json.items.map((item) => item.price.id)).toEqual([
				price.id,
			]);
		}, 60_000);

		test("deactivating a meter while a subscription is created on it lets exactly one of the two succeed", async () => {
			const adapter = app.context.internalAdapter;
			const outcomes: string[] = [];
			for (let trial = 0; trial < 12; trial++) {
				const meter = await seeds.seedMeter();
				const price = await seeds.seedMeteredPrice(meter.id, 100);
				const buyer = await seeds.seedCustomer();

				const [deactivation, subscription] = await Promise.allSettled([
					adapter.updateMeter(meter.id, { active: false }),
					adapter.createSubscription({
						customer_id: buyer.id,
						items: [{ price_id: price.id, quantity: 1 }],
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 30,
						cancel_at_period_end: false,
					}),
				]);
				const refusal = (settled: PromiseSettledResult<unknown>) =>
					settled.status === "rejected" && settled.reason instanceof ApiError
						? `${settled.reason.statusCode} ${settled.reason.errorCode}`
						: settled.status;
				outcomes.push(`${refusal(deactivation)} | ${refusal(subscription)}`);
				const meterRow = await adapter.findMeterById(meter.id);
				const liveItems = await rowCount(
					"select count(*) as total from subscription_items si join prices p on p.id = si.price_id join subscriptions s on s.id = si.subscription_id where p.meter_id = $1 and si.ended_at is null and s.status not in ('CANCELED', 'INCOMPLETE_EXPIRED')",
					[stripPrefix(meter.id)],
				);

				expect(meterRow?.active === false && liveItems > 0).toBe(false);
			}

			for (const outcome of outcomes) {
				expect([
					"fulfilled | 409 METER_INACTIVE",
					"409 METER_IN_USE | fulfilled",
				]).toContain(outcome);
			}
		}, 120_000);
	},
);
