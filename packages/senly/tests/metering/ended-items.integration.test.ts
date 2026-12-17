import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	type SubscriptionResponse,
	usageEventCreateSchema,
} from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

type MeteredLine = {
	price_id: string;
	description: string;
	quantity: number;
	amount: number;
	period_start: Date;
	period_end: Date;
};

describe.skipIf(skip !== null)(
	"ended metered items bill their own usage window (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const next = () => {
			seq += 1;
			return `${Date.now()}_${seq}`;
		};

		const seedCustomer = () =>
			kit.internalAdapter.createCustomer({
				email: `ended-${next()}@example.com`,
				first_name: "Mwangi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				external_id: `user_${randomUUID()}`,
			});

		const seedProduct = () =>
			kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
				}),
			);

		const seedMeter = () => {
			const key = next();
			return kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${key}`,
					slug: `calls_${key}`,
					event_name: `calls.${key}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
		};

		const seedMeteredPrice = async (meterId: string, unitAmount: number) =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: (await seedProduct()).id,
					meter_id: meterId,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);

		const seedLicensedPrice = async () =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: (await seedProduct()).id,
					unit_amount: 500,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);

		const seedTieredPrice = async () => {
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: (await seedProduct()).id,
					currency: Currency.KES,
					type: Price.RECURRING,
					pricing_model: Model.TIERED,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			await kit.internalAdapter.createPriceTiers(price.id, [
				{ up_to: 10, unit_amount: 100, flat_amount: 0 },
				{ up_to: null, unit_amount: 50, flat_amount: 0 },
			]);
			return price;
		};

		const subscribe = (
			customerId: string,
			priceIds: string[],
			cancelAtPeriodEnd = false,
		) =>
			kit.internalAdapter.createSubscription({
				customer_id: customerId,
				items: priceIds.map((price_id) => ({ price_id, quantity: 1 })),
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: cancelAtPeriodEnd,
			});

		const itemOf = (subscription: SubscriptionResponse, priceId: string) => {
			const item = subscription.items.find(
				(entry) => entry.price.id === priceId,
			);
			if (!item) throw new Error(`No item on price ${priceId}`);
			return item;
		};

		const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
			kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = least(billing_cycle_anchor, $2) where id = $1",
				[stripPrefix(subscriptionId), start, end],
			);

		const endItem = (itemId: string, endedAt: Date) =>
			kit.pool.query(
				"update subscription_items set ended_at = $2 where id = $1",
				[stripPrefix(itemId), endedAt],
			);

		const closePeriod = async (
			subscriptionId: string,
			period: { start: Date; end: Date },
		) => {
			await setPeriod(
				subscriptionId,
				period.end,
				new Date(period.end.getTime() + 30 * DAY_MS),
			);
			const invoice = await kit.internalAdapter.createRenewalInvoice(
				subscriptionId,
				period,
			);
			if (!invoice) throw new Error("renewal created no invoice");
			const { rows } = await kit.pool.query<
				Omit<MeteredLine, "quantity" | "amount"> & {
					quantity: string;
					amount: string;
				}
			>(
				"select price_id, description, quantity, amount, period_start, period_end from invoice_line_items where invoice_id = $1 and period_start is not null and (meter_id is not null or description like '%reported units%') order by amount desc, id",
				[stripPrefix(invoice.id)],
			);
			return {
				invoice,
				lines: rows.map((row) => ({
					...row,
					quantity: Number(row.quantity),
					amount: Number(row.amount),
				})),
			};
		};

		const recordEvent = (
			externalId: string,
			eventName: string,
			quantity: number,
			timestamp: Date,
		) =>
			kit.internalAdapter.createUsageEvent({
				...usageEventCreateSchema.parse({
					external_customer_id: externalId,
					event_name: eventName,
					properties: { quantity },
					idempotency_key: `usage-${randomUUID()}`,
				}),
				timestamp,
			});

		const period = () => {
			const end = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
			return { start: new Date(end.getTime() - 30 * DAY_MS), end };
		};

		const outcome = async <T>(work: Promise<T>): Promise<string> => {
			try {
				await work;
				return "ok";
			} catch (error) {
				return error instanceof ApiError
					? `${error.statusCode} ${error.errorCode}`
					: String(error);
			}
		};

		test("an ended item with no live item on its meter bills usage from the period start to the moment it ended", async () => {
			const window = period();
			const meter = await seedMeter();
			const metered = await seedMeteredPrice(meter.id, 100);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			await setPeriod(subscription.id, window.start, window.end);
			const endedAt = new Date(window.start.getTime() + 10 * DAY_MS);
			await endItem(itemOf(subscription, metered.id).id, endedAt);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				5,
				new Date(window.start.getTime() + 5 * DAY_MS),
			);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				7,
				new Date(window.start.getTime() + 20 * DAY_MS),
			);

			const renewal = await closePeriod(subscription.id, window);

			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({
				quantity: 5,
				amount: 500,
				period_start: window.start,
				period_end: endedAt,
			});
			expect(renewal.lines[0]!.price_id).toBe(stripPrefix(metered.id));
		}, 30_000);

		test("a live item on the same meter bills the whole period once, however many items on that meter ended", async () => {
			const window = period();
			const meter = await seedMeter();
			const ended = await seedMeteredPrice(meter.id, 100);
			const live = await seedMeteredPrice(meter.id, 10);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				ended.id,
				live.id,
			]);
			await setPeriod(subscription.id, window.start, window.end);
			await endItem(
				itemOf(subscription, ended.id).id,
				new Date(window.start.getTime() + 10 * DAY_MS),
			);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				5,
				new Date(window.start.getTime() + 5 * DAY_MS),
			);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				7,
				new Date(window.start.getTime() + 20 * DAY_MS),
			);

			const renewal = await closePeriod(subscription.id, window);

			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({
				quantity: 12,
				amount: 120,
				period_start: window.start,
				period_end: window.end,
			});
			expect(renewal.lines[0]!.price_id).toBe(stripPrefix(live.id));
		}, 30_000);

		test("two ended items on one meter bill its usage once, through the item that ended last", async () => {
			const window = period();
			const meter = await seedMeter();
			const first = await seedMeteredPrice(meter.id, 100);
			const second = await seedMeteredPrice(meter.id, 10);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				first.id,
				second.id,
			]);
			await setPeriod(subscription.id, window.start, window.end);
			const lastEnd = new Date(window.start.getTime() + 15 * DAY_MS);
			await endItem(
				itemOf(subscription, first.id).id,
				new Date(window.start.getTime() + 8 * DAY_MS),
			);
			await endItem(itemOf(subscription, second.id).id, lastEnd);
			for (const [days, quantity] of [
				[5, 3],
				[12, 4],
				[20, 9],
			] as const) {
				await recordEvent(
					customer.external_id!,
					meter.event_name,
					quantity,
					new Date(window.start.getTime() + days * DAY_MS),
				);
			}

			const renewal = await closePeriod(subscription.id, window);

			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({
				quantity: 7,
				amount: 70,
				period_end: lastEnd,
			});
			expect(renewal.lines[0]!.price_id).toBe(stripPrefix(second.id));
		}, 30_000);

		test("an item that ended in an earlier period bills nothing", async () => {
			const window = period();
			const meter = await seedMeter();
			const metered = await seedMeteredPrice(meter.id, 100);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			await setPeriod(subscription.id, window.start, window.end);
			await endItem(
				itemOf(subscription, metered.id).id,
				new Date(window.start.getTime() - DAY_MS),
			);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				5,
				new Date(window.start.getTime() + 5 * DAY_MS),
			);

			const renewal = await closePeriod(subscription.id, window);

			expect(renewal.lines).toEqual([]);
		}, 30_000);

		test("an event at exactly the moment the item ended is not counted, and one a millisecond earlier is", async () => {
			const window = period();
			const meter = await seedMeter();
			const metered = await seedMeteredPrice(meter.id, 100);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			await setPeriod(subscription.id, window.start, window.end);
			const endedAt = new Date(window.start.getTime() + 10 * DAY_MS);
			await endItem(itemOf(subscription, metered.id).id, endedAt);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				4,
				new Date(endedAt.getTime() - 1),
			);
			await recordEvent(customer.external_id!, meter.event_name, 6, endedAt);

			const renewal = await closePeriod(subscription.id, window);

			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({ quantity: 4, amount: 400 });
		}, 30_000);

		test("deleting a METERED item answers deleted: true and its usage up to the deletion is billed at renewal", async () => {
			const meter = await seedMeter();
			const metered = await seedMeteredPrice(meter.id, 100);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			const start = new Date(Date.now() - 30 * DAY_MS);
			const end = new Date(Date.now() + 60 * 60 * 1000);
			await setPeriod(subscription.id, start, end);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				5,
				new Date(Date.now() - 10 * DAY_MS),
			);
			const meteredItem = itemOf(subscription, metered.id);

			const deleted = await kit.internalAdapter.deleteSubscriptionItem(
				meteredItem.id,
			);
			const {
				rows: [stored],
			} = await kit.pool.query<{ ended_at: Date | null }>(
				"select ended_at from subscription_items where id = $1",
				[stripPrefix(meteredItem.id)],
			);
			const renewal = await closePeriod(subscription.id, { start, end });

			expect(deleted).toMatchObject({ deleted: true, id: meteredItem.id });
			expect(stored?.ended_at).toBeInstanceOf(Date);
			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({
				quantity: 5,
				amount: 500,
				period_start: start,
			});
			expect(renewal.lines[0]!.period_end.getTime()).toBe(
				stored!.ended_at!.getTime(),
			);
		}, 30_000);

		test("deleting an item that reported usage records answers deleted: true and bills those records at renewal", async () => {
			const tiered = await seedTieredPrice();
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				tiered.id,
			]);
			const start = new Date(Date.now() - 30 * DAY_MS);
			const end = new Date(Date.now() + 60 * 60 * 1000);
			await setPeriod(subscription.id, start, end);
			const tieredItem = itemOf(subscription, tiered.id);
			for (const quantity of [8, 12]) {
				await kit.internalAdapter.createUsageRecord({
					subscription_item_id: tieredItem.id,
					quantity,
					recorded_at: Math.floor((Date.now() - 3_600_000) / 1000),
					idempotency_key: randomUUID(),
				});
			}

			const deleted = await kit.internalAdapter.deleteSubscriptionItem(
				tieredItem.id,
			);
			const renewal = await closePeriod(subscription.id, { start, end });

			expect(deleted).toMatchObject({ deleted: true });
			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({
				description: expect.stringContaining("20 reported units"),
				quantity: 20,
				amount: 1500,
			});
		}, 30_000);

		test("of several concurrent deletes of one metered item exactly one succeeds and its usage is billed once", async () => {
			const meter = await seedMeter();
			const metered = await seedMeteredPrice(meter.id, 100);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			const start = new Date(Date.now() - 30 * DAY_MS);
			const end = new Date(Date.now() + 60 * 60 * 1000);
			await setPeriod(subscription.id, start, end);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				5,
				new Date(Date.now() - 10 * DAY_MS),
			);
			const meteredItem = itemOf(subscription, metered.id);

			const outcomes = await Promise.all(
				Array.from({ length: 6 }, () =>
					outcome(kit.internalAdapter.deleteSubscriptionItem(meteredItem.id)),
				),
			);
			const { rows: remaining } = await kit.pool.query<{
				ended_at: Date | null;
			}>(
				"select ended_at from subscription_items where subscription_id = $1 and price_id = $2",
				[stripPrefix(subscription.id), stripPrefix(metered.id)],
			);
			const renewal = await closePeriod(subscription.id, { start, end });

			expect(outcomes.filter((result) => result === "ok")).toHaveLength(1);
			expect(
				outcomes.filter(
					(result) => result === "404 SUBSCRIPTION_ITEM_NOT_FOUND",
				),
			).toHaveLength(5);
			expect(remaining).toHaveLength(1);
			expect(renewal.lines).toHaveLength(1);
			expect(renewal.lines[0]).toMatchObject({ quantity: 5, amount: 500 });
		}, 60_000);

		test("a backdated event after an item ended is accepted once another subscription bills the meter, and one before it ended is still refused", async () => {
			const window = period();
			const meter = await seedMeter();
			const ended = await seedMeteredPrice(meter.id, 100);
			const successor = await seedMeteredPrice(meter.id, 10);
			const licensed = await seedLicensedPrice();
			const customer = await seedCustomer();
			const first = await subscribe(customer.id, [licensed.id, ended.id]);
			await setPeriod(first.id, window.start, window.end);
			await kit.pool.query(
				"update subscriptions set billing_cycle_anchor = $2 where id = $1",
				[stripPrefix(first.id), new Date(window.start.getTime() - 60 * DAY_MS)],
			);
			const endedAt = new Date(window.start.getTime() - 20 * DAY_MS);
			await endItem(itemOf(first, ended.id).id, endedAt);
			await subscribe(customer.id, [successor.id]);

			const before = await outcome(
				recordEvent(
					customer.external_id!,
					meter.event_name,
					3,
					new Date(endedAt.getTime() - 10 * DAY_MS),
				),
			);
			const after = await outcome(
				recordEvent(
					customer.external_id!,
					meter.event_name,
					3,
					new Date(endedAt.getTime() + 10 * DAY_MS),
				),
			);
			const { rows: stored } = await kit.pool.query<{ total: string }>(
				"select count(*) as total from usage_events where customer_id = $1",
				[stripPrefix(customer.id)],
			);

			expect(before).toBe("400 TIMESTAMP_IN_INVOICED_PERIOD");
			expect(after).toBe("ok");
			expect(Number(stored[0]?.total)).toBe(1);
		}, 30_000);
	},
);
