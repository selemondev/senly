import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	SubscriptionStatus,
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

import {
	getCurrentDBAdapterAsyncLocalStorage,
	runWithTransaction,
} from "@/core/context/transaction";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	usageEventCreateSchema,
} from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)("metering guards (real PostgreSQL)", () => {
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
		return `${seq}`;
	};

	const seedCustomer = () =>
		kit.internalAdapter.createCustomer({
			email: `metering-guards-${next()}@example.com`,
			first_name: "Akinyi",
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

	const subscribe = (customerId: string, priceId: string) =>
		kit.internalAdapter.createSubscription({
			customer_id: customerId,
			items: [{ price_id: priceId, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});

	const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
		kit.pool.query(
			"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
			[stripPrefix(subscriptionId), start, end],
		);

	const seedMeter = (eventName: string) =>
		kit.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `Meter ${next()}`,
				slug: `meter_${seq}`,
				event_name: eventName,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);

	const seedMeteredPrice = async (meterId: string) =>
		kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: (await seedProduct()).id,
				meter_id: meterId,
				unit_amount: 100,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);

	const recordEvent = (externalId: string, eventName: string) =>
		kit.internalAdapter
			.createUsageEvent({
				...usageEventCreateSchema.parse({
					external_customer_id: externalId,
					event_name: eventName,
					properties: { quantity: 10 },
					idempotency_key: `usage-${randomUUID()}`,
				}),
				timestamp: new Date(),
			})
			.then(
				() => "recorded",
				(error: { errorCode?: string }) => error.errorCode ?? "error",
			);

	const deactivate = (meterId: string) =>
		kit.internalAdapter.updateMeter(meterId, { active: false }).then(
			(meter) => (meter.active ? "active" : "deactivated"),
			(error: { errorCode?: string; statusCode?: number }) =>
				`${error.statusCode} ${error.errorCode}`,
		);

	test("a usage record sent while the renewal transaction is open is billed or refused, never lost", async () => {
		const product = await seedProduct();
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: Model.TIERED,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		await kit.internalAdapter.createPriceTiers(price.id, [
			{ up_to: null, unit_amount: 100, flat_amount: 0 },
		]);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, price.id);
		const itemId = subscription.items[0]!.id;
		const periodEnd = Math.floor((Date.now() - 60_000) / 1000);
		const closed = {
			start: new Date(periodEnd * 1000 - 30 * DAY_MS),
			end: new Date(periodEnd * 1000),
		};
		await setPeriod(subscription.id, closed.start, closed.end);
		const storage = await getCurrentDBAdapterAsyncLocalStorage();
		let inflight: Promise<unknown> = Promise.resolve();

		const invoice = await runWithTransaction(kit.adapter, async () => {
			await kit.internalAdapter.advanceSubscriptionPeriod(subscription.id, {
				expectedStatuses: [SubscriptionStatus.ACTIVE],
				expectedPeriodEnd: periodEnd,
			});
			const renewal = await kit.internalAdapter.createRenewalInvoice(
				subscription.id,
				closed,
			);
			inflight = storage
				.exit(() =>
					runWithTransaction(kit.adapter, () =>
						kit.internalAdapter.createUsageRecord({
							subscription_item_id: itemId,
							quantity: 9,
							recorded_at: periodEnd - 1,
							idempotency_key: randomUUID(),
						}),
					),
				)
				.catch((error: { errorCode?: string; statusCode?: number }) => error);
			const settled = inflight.then(() => true);
			for (;;) {
				const done = await Promise.race([
					settled,
					kit.pool
						.query<{ waiting: string }>(
							"select count(*) as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
						)
						.then((result) => Number(result.rows[0]!.waiting) > 0),
				]);
				if (done) break;
			}
			return renewal;
		});
		const outcome = await inflight;
		const { rows: usageLines } = await kit.pool.query<{ description: string }>(
			"select description from invoice_line_items where invoice_id = $1 and description like '%reported units%'",
			[stripPrefix(invoice!.id)],
		);
		const { rows: stored } = await kit.pool.query<{ recorded_at: Date }>(
			"select recorded_at from usage_records where subscription_item_id = $1",
			[stripPrefix(itemId)],
		);

		expect(outcome).toMatchObject({
			errorCode: "RECORDED_AT_IN_INVOICED_PERIOD",
		});
		expect(stored).toEqual([]);
		expect(usageLines).toEqual([]);
	}, 30_000);

	test("a usage record that waits on an immediate cancel is refused, never stored on the canceled subscription", async () => {
		const product = await seedProduct();
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				currency: Currency.KES,
				type: Price.RECURRING,
				pricing_model: Model.TIERED,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		await kit.internalAdapter.createPriceTiers(price.id, [
			{ up_to: null, unit_amount: 100, flat_amount: 0 },
		]);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, price.id);
		const itemId = subscription.items[0]!.id;
		const storage = await getCurrentDBAdapterAsyncLocalStorage();
		let inflight: Promise<unknown> = Promise.resolve();

		await runWithTransaction(kit.adapter, async () => {
			await kit.internalAdapter.cancelSubscription(subscription.id);
			inflight = storage
				.exit(() =>
					kit.internalAdapter.createUsageRecord({
						subscription_item_id: itemId,
						quantity: 7,
						idempotency_key: randomUUID(),
					}),
				)
				.catch((error: { errorCode?: string; statusCode?: number }) => error);
			const settled = inflight.then(() => true);
			for (;;) {
				const done = await Promise.race([
					settled,
					kit.pool
						.query<{ waiting: string }>(
							"select count(*) as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
						)
						.then((result) => Number(result.rows[0]!.waiting) > 0),
				]);
				if (done) break;
			}
		});
		const outcome = await inflight;
		const { rows: stored } = await kit.pool.query<{ id: string }>(
			"select id from usage_records where subscription_item_id = $1",
			[stripPrefix(itemId)],
		);
		const { rows: state } = await kit.pool.query<{ status: string }>(
			"select status from subscriptions where id = $1",
			[stripPrefix(subscription.id)],
		);

		expect(outcome).toMatchObject({
			errorCode: "SUBSCRIPTION_NOT_ACTIVE",
			statusCode: 409,
		});
		expect(stored).toEqual([]);
		expect(state).toEqual([{ status: SubscriptionStatus.CANCELED }]);
	}, 30_000);

	test.for([
		{ status: SubscriptionStatus.ACTIVE, deactivated: "409 METER_IN_USE" },
		{ status: SubscriptionStatus.TRIALING, deactivated: "409 METER_IN_USE" },
		{ status: SubscriptionStatus.PAST_DUE, deactivated: "409 METER_IN_USE" },
		{ status: SubscriptionStatus.PAUSED, deactivated: "409 METER_IN_USE" },
		{ status: SubscriptionStatus.CANCELED, deactivated: "deactivated" },
		{
			status: SubscriptionStatus.INCOMPLETE_EXPIRED,
			deactivated: "deactivated",
		},
	])(
		"deactivating a meter a $status subscription bills answers $deactivated",
		async ({ status, deactivated }) => {
			const eventName = `retired.${next()}`;
			const meter = await seedMeter(eventName);
			const price = await seedMeteredPrice(meter.id);
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, price.id);
			await kit.pool.query(
				"update subscriptions set status = $2, current_period_start = now() - interval '1 day', current_period_end = now() + interval '1 day' where id = $1",
				[stripPrefix(subscription.id), status],
			);

			const outcome = await deactivate(meter.id);
			const recorded = await recordEvent(customer.external_id!, eventName);

			expect([outcome, recorded]).toEqual([
				deactivated,
				deactivated === "deactivated" ? "NO_ACTIVE_METER" : "recorded",
			]);
		},
	);

	test("a meter no subscription bills can be deactivated", async () => {
		const meter = await seedMeter(`unused.${next()}`);
		await seedMeteredPrice(meter.id);

		expect(await deactivate(meter.id)).toBe("deactivated");
	});

	test("a meter deactivation racing an uncommitted subscription on the meter waits and answers 409", async () => {
		const meter = await seedMeter(`racing.${next()}`);
		const price = await seedMeteredPrice(meter.id);
		const customer = await seedCustomer();
		const storage = await getCurrentDBAdapterAsyncLocalStorage();
		let inflight: Promise<string> = Promise.resolve("");

		await runWithTransaction(kit.adapter, async () => {
			await subscribe(customer.id, price.id);
			inflight = storage.exit(() => deactivate(meter.id));
			const settled = inflight.then(() => true);
			for (;;) {
				const done = await Promise.race([
					settled,
					kit.pool
						.query<{ waiting: string }>(
							"select count(*) as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
						)
						.then((result) => Number(result.rows[0]!.waiting) > 0),
				]);
				if (done) break;
			}
		});

		expect(await inflight).toBe("409 METER_IN_USE");
		expect((await kit.internalAdapter.findMeterById(meter.id))?.active).toBe(
			true,
		);
	});

	const outcome = (work: Promise<unknown>) =>
		work.then(
			() => "created",
			(error: { errorCode?: string; statusCode?: number }) =>
				`${error.statusCode} ${error.errorCode}`,
		);

	test("a second live subscription for one customer on the same meter answers 409 METER_ALREADY_SUBSCRIBED", async () => {
		const meter = await seedMeter(`shared.${next()}`);
		const first = await seedMeteredPrice(meter.id);
		const second = await seedMeteredPrice(meter.id);
		const customer = await seedCustomer();
		const other = await seedCustomer();
		const live = await subscribe(customer.id, first.id);

		expect(await outcome(subscribe(customer.id, second.id))).toBe(
			"409 METER_ALREADY_SUBSCRIBED",
		);
		expect(await outcome(subscribe(other.id, second.id))).toBe("created");

		await kit.pool.query(
			"update subscriptions set status = 'CANCELED' where id = $1",
			[stripPrefix(live.id)],
		);
		expect(await outcome(subscribe(customer.id, second.id))).toBe("created");
	});

	test("an item, item price change or item list that puts the meter on another live subscription answers 409", async () => {
		const meter = await seedMeter(`shared.${next()}`);
		const onMeter = await seedMeteredPrice(meter.id);
		const elsewhere = await seedMeteredPrice(
			(await seedMeter(`other.${next()}`)).id,
		);
		const customer = await seedCustomer();
		await subscribe(customer.id, onMeter.id);
		const target = await subscribe(customer.id, elsewhere.id);
		const [item] = target.items;

		expect(
			await outcome(
				kit.internalAdapter.createSubscriptionItem({
					subscription_id: target.id,
					price_id: onMeter.id,
					quantity: 1,
				}),
			),
		).toBe("409 METER_ALREADY_SUBSCRIBED");
		expect(
			await outcome(
				kit.internalAdapter.updateSubscriptionItem(item!.id, {
					price_id: onMeter.id,
				}),
			),
		).toBe("409 METER_ALREADY_SUBSCRIBED");
		expect(
			await outcome(
				kit.internalAdapter.updateSubscription(target.id, {
					items: [{ price_id: onMeter.id, quantity: 1 }],
				}),
			),
		).toBe("409 METER_ALREADY_SUBSCRIBED");
		expect(
			(
				await kit.internalAdapter.findSubscriptionItemsBySubscription(target.id)
			).map((row) => row.price_id),
		).toEqual([elsewhere.id]);
	});

	test("several prices on one meter inside one subscription are allowed", async () => {
		const meter = await seedMeter(`shared.${next()}`);
		const first = await seedMeteredPrice(meter.id);
		const second = await seedMeteredPrice(meter.id);
		const third = await seedMeteredPrice(meter.id);
		const customer = await seedCustomer();
		const subscription = await kit.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [
				{ price_id: first.id, quantity: 1 },
				{ price_id: second.id, quantity: 1 },
			],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});

		expect(
			await outcome(
				kit.internalAdapter.createSubscriptionItem({
					subscription_id: subscription.id,
					price_id: third.id,
					quantity: 1,
				}),
			),
		).toBe("created");
	});

	test("twelve concurrent subscriptions for one customer on one meter create exactly one", async () => {
		const meter = await seedMeter(`shared.${next()}`);
		const prices = await Promise.all(
			Array.from({ length: 12 }, () => seedMeteredPrice(meter.id)),
		);
		const customer = await seedCustomer();

		const outcomes = await Promise.all(
			prices.map((price) => outcome(subscribe(customer.id, price.id))),
		);

		expect(outcomes.filter((result) => result === "created")).toHaveLength(1);
		expect(
			outcomes.filter((result) => result === "409 METER_ALREADY_SUBSCRIBED"),
		).toHaveLength(11);
	});

	test("allowSharedMeterSubscriptions lets one customer hold two subscriptions on the same meter", async () => {
		const shared = createInternalAdapter(kit.adapter, {
			allowSharedMeterSubscriptions: true,
		});
		const meter = await seedMeter(`shared.${next()}`);
		const first = await seedMeteredPrice(meter.id);
		const second = await seedMeteredPrice(meter.id);
		const customer = await seedCustomer();
		const subscribeShared = (priceId: string) =>
			shared.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});

		expect(await outcome(subscribeShared(first.id))).toBe("created");
		expect(await outcome(subscribeShared(second.id))).toBe("created");
	});
});
