import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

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
const INTEGER_MAX = 2_147_483_647;
const EVENT_VOLUME = Number(process.env.USAGE_STRESS_EVENTS ?? 800);
const BULK_VOLUME = 50_000;

type Tier = { up_to: number | null; unit_amount: number; flat_amount: number };

type StoredEvent = {
	id: string;
	timestamp: number;
	quantity: number;
	region: string;
};

const seeded = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
};

const inBatches = async <T, R>(
	items: T[],
	width: number,
	run: (item: T) => Promise<R>,
) => {
	for (let index = 0; index < items.length; index += width) {
		await Promise.all(items.slice(index, index + width).map(run));
	}
};

const referenceTiered = (
	model: Model,
	quantity: number,
	tiers: Tier[],
): number => {
	if (quantity === 0) return tiers[0]?.flat_amount ?? 0;
	if (model === Model.VOLUME) {
		const tier = tiers.find(
			(candidate) => candidate.up_to === null || quantity <= candidate.up_to,
		)!;
		return tier.unit_amount * quantity + tier.flat_amount;
	}
	let amount = 0;
	let lower = 0;
	for (const tier of tiers) {
		const upper = tier.up_to ?? Number.POSITIVE_INFINITY;
		const units = Math.max(0, Math.min(quantity, upper) - lower);
		if (units > 0) amount += units * tier.unit_amount + tier.flat_amount;
		if (tier.up_to !== null) lower = tier.up_to;
	}
	return amount;
};

const referenceAggregate = (
	aggregation: UsageAggregation,
	events: StoredEvent[],
	start: number,
	end: number,
): number => {
	const window = events
		.filter(
			(event) =>
				event.timestamp < end &&
				(aggregation === UsageAggregation.LAST_EVER ||
					event.timestamp >= start),
		)
		.sort(
			(left, right) =>
				left.timestamp - right.timestamp || (left.id < right.id ? -1 : 1),
		);
	switch (aggregation) {
		case UsageAggregation.COUNT:
			return window.length;
		case UsageAggregation.SUM:
			return window.reduce((sum, event) => sum + event.quantity, 0);
		case UsageAggregation.MAX:
			return window.reduce((max, event) => Math.max(max, event.quantity), 0);
		default:
			return window.at(-1)?.quantity ?? 0;
	}
};

describe.skipIf(skip !== null)(
	"usage billing under stress (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		let seq = 0;
		const next = () => {
			seq += 1;
			return `${Date.now()}_${seq}`;
		};

		const seedCustomer = () =>
			kit.internalAdapter.createCustomer({
				email: `usage-stress-${next()}@example.com`,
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

		const seedMeter = (
			aggregation: UsageAggregation,
			eventName: string,
			filter?: Record<string, string>,
		) => {
			const key = next();
			return kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Meter ${key}`,
					slug: `meter_${key}`,
					event_name: eventName,
					filter,
					aggregation,
					aggregation_property:
						aggregation === UsageAggregation.COUNT ? undefined : "quantity",
					active: true,
				}),
			);
		};

		const seedMeteredPrice = async (
			productId: string,
			meterId: string,
			options: {
				model?: Model;
				unitAmount?: number;
				aggregation?: UsageAggregation;
				tiers?: Tier[];
				divideBy?: number;
				round?: "UP" | "DOWN";
			} = {},
		) => {
			const model = options.model ?? Model.PER_UNIT;
			const tiered = model === Model.TIERED || model === Model.VOLUME;
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					meter_id: meterId,
					unit_amount: tiered ? undefined : (options.unitAmount ?? 100),
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: model,
					usage_aggregation:
						model === Model.PACKAGE
							? undefined
							: (options.aggregation ?? UsageAggregation.SUM),
					billing_interval: "MONTH",
					billing_interval_count: 1,
					transform_quantity: options.divideBy
						? { divide_by: options.divideBy, round: options.round ?? "UP" }
						: undefined,
				}),
			);
			if (options.tiers) {
				await kit.internalAdapter.createPriceTiers(price.id, options.tiers);
			}
			return price;
		};

		const subscribe = (
			customerId: string,
			items: Array<{ price_id: string; quantity: number }>,
		) =>
			kit.internalAdapter.createSubscription({
				customer_id: customerId,
				items,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});

		const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
			kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = least(billing_cycle_anchor, $2) where id = $1",
				[stripPrefix(subscriptionId), start, end],
			);

		const renewInto = async (
			subscriptionId: string,
			closed: { start: Date; end: Date },
			nextEnd: Date,
		) => {
			await setPeriod(subscriptionId, closed.end, nextEnd);
			return kit.internalAdapter.createRenewalInvoice(subscriptionId, closed);
		};

		const openPeriod = {
			start: new Date(Date.now() - 30 * DAY_MS),
			end: new Date(Date.now() - 60_000),
		};
		const insideOpenPeriod = new Date(openPeriod.start.getTime() + 10 * DAY_MS);
		const renew = (subscriptionId: string) =>
			renewInto(
				subscriptionId,
				openPeriod,
				new Date(openPeriod.end.getTime() + 30 * DAY_MS),
			);

		const linesOf = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				price_id: string | null;
				quantity: string;
				amount: string;
			}>(
				"select price_id, quantity, amount from invoice_line_items where invoice_id = $1",
				[stripPrefix(invoiceId)],
			);
			return rows.map((row) => ({
				price_id: row.price_id,
				quantity: Number(row.quantity),
				amount: Number(row.amount),
			}));
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ id: string; subtotal: string }>(
				"select id, subtotal from invoices where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row) => ({
				id: row.id,
				subtotal: Number(row.subtotal),
			}));
		};

		const creditState = async (customerId: string, meterId: string) => {
			const { rows } = await kit.pool.query<{
				available: string | null;
				consumed: string;
				granted: string;
			}>(
				`select
					(select available from customer_meter_credit_balances where customer_id = $1 and meter_id = $2) as available,
					(select coalesce(sum(amount), 0) from customer_meter_credit_consumptions where customer_id = $1 and meter_id = $2) as consumed,
					(select coalesce(sum(amount), 0) from customer_meter_credits where customer_id = $1 and meter_id = $2) as granted`,
				[stripPrefix(customerId), stripPrefix(meterId)],
			);
			const row = rows[0]!;
			return {
				available: Number(row.available ?? 0),
				consumed: Number(row.consumed),
				granted: Number(row.granted),
			};
		};

		const recordEvent = (
			externalId: string,
			eventName: string,
			properties: Record<string, string | number>,
			timestamp: Date,
			idempotencyKey = `usage-${randomUUID()}`,
		) =>
			kit.internalAdapter.createUsageEvent({
				...usageEventCreateSchema.parse({
					external_customer_id: externalId,
					event_name: eventName,
					properties,
					idempotency_key: idempotencyKey,
				}),
				timestamp,
			});

		const expectApiError = async <T>(operation: () => Promise<T>) => {
			try {
				await operation();
			} catch (error) {
				if (error instanceof ApiError) return error;
				throw error;
			}
			throw new Error("Expected ApiError");
		};

		test("concurrent ingestion with replayed keys matches every aggregation at invoice time", async () => {
			const random = seeded(20_261_011);
			const eventName = `api.${next()}`;
			const aggregations = [
				UsageAggregation.COUNT,
				UsageAggregation.SUM,
				UsageAggregation.MAX,
				UsageAggregation.LAST_DURING_PERIOD,
				UsageAggregation.LAST_EVER,
			];
			const meters = await Promise.all(
				aggregations.map((aggregation) => seedMeter(aggregation, eventName)),
			);
			const filtered = await seedMeter(UsageAggregation.SUM, eventName, {
				region: "ke",
			});
			const customer = await seedCustomer();
			const neighbour = await seedCustomer();

			const start = openPeriod.start.getTime();
			const end = openPeriod.end.getTime();
			const span = end - start;
			type Spec = {
				key: string;
				customer: "own" | "neighbour";
				quantity: number;
				region: string;
				timestamp: number;
			};
			const specs: Spec[] = [];
			const boundaries = [start - 1, start, start + 1, end - 1, end, end + 1];
			for (let index = 0; index < EVENT_VOLUME; index++) {
				const roll = random();
				const timestamp =
					index < boundaries.length
						? boundaries[index]!
						: roll < 0.1
							? start - Math.floor(random() * span)
							: roll < 0.2
								? end + Math.floor(random() * DAY_MS)
								: start + Math.floor(random() * span);
				specs.push({
					key: `k-${index}`,
					customer: "own",
					quantity: Math.floor(random() * 100_000),
					region: random() < 0.5 ? "ke" : "ug",
					timestamp,
				});
			}
			const sends: Spec[] = [...specs];
			for (const spec of specs) {
				if (random() < 0.15) sends.push({ ...spec });
				if (random() < 0.1) {
					sends.push({
						...spec,
						customer: "neighbour",
						quantity: Math.floor(random() * 100_000),
					});
				}
			}
			for (let index = sends.length - 1; index > 0; index--) {
				const swap = Math.floor(random() * (index + 1));
				[sends[index], sends[swap]] = [sends[swap]!, sends[index]!];
			}

			const stored = new Map<string, StoredEvent>();
			const storedNeighbour = new Map<string, StoredEvent>();
			await inBatches(sends, 64, async (spec) => {
				const external =
					spec.customer === "own"
						? customer.external_id!
						: neighbour.external_id!;
				const event = await recordEvent(
					external,
					eventName,
					{ quantity: spec.quantity, region: spec.region },
					new Date(spec.timestamp),
					spec.key,
				);
				const target = spec.customer === "own" ? stored : storedNeighbour;
				const previous = target.get(spec.key);
				if (previous) expect(stripPrefix(event.id)).toBe(previous.id);
				target.set(spec.key, {
					id: stripPrefix(event.id),
					timestamp: spec.timestamp,
					quantity: spec.quantity,
					region: spec.region,
				});
			});

			const bulk = Array.from({ length: BULK_VOLUME }, (_, index) => ({
				id: uuidv7(),
				key: `bulk-${index}`,
				quantity: Math.floor(random() * 1000),
				region: random() < 0.5 ? "ke" : "ug",
				timestamp:
					start - Math.floor(span / 10) + Math.floor(random() * span * 1.2),
			}));
			for (let index = 0; index < bulk.length; index += 10_000) {
				const page = bulk.slice(index, index + 10_000);
				await kit.pool.query(
					`insert into usage_events (id, external_customer_id, customer_id, name, properties, idempotency_key, timestamp)
					 select id, $2, $3, $4, jsonb_build_object('quantity', quantity, 'region', region), key, to_timestamp(ms / 1000.0)
					 from unnest($1::uuid[], $5::int[], $6::text[], $7::text[], $8::bigint[]) as row(id, quantity, region, key, ms)`,
					[
						page.map((row) => row.id),
						customer.external_id,
						stripPrefix(customer.id),
						eventName,
						page.map((row) => row.quantity),
						page.map((row) => row.region),
						page.map((row) => row.key),
						page.map((row) => row.timestamp),
					],
				);
			}
			for (const row of bulk) stored.set(row.key, row);

			const { rows: counts } = await kit.pool.query<{
				customer_id: string;
				events: string;
			}>(
				"select customer_id, count(*) as events from usage_events where name = $1 group by customer_id",
				[eventName],
			);
			const countByCustomer = new Map(
				counts.map((row) => [row.customer_id, Number(row.events)]),
			);
			expect(countByCustomer.get(stripPrefix(customer.id))).toBe(stored.size);
			expect(countByCustomer.get(stripPrefix(neighbour.id))).toBe(
				storedNeighbour.size,
			);

			const ownEvents = [...stored.values()];
			const expected = new Map<string, number>();
			for (const [index, meter] of meters.entries()) {
				expected.set(
					meter.id,
					referenceAggregate(aggregations[index]!, ownEvents, start, end),
				);
			}
			expected.set(
				filtered.id,
				referenceAggregate(
					UsageAggregation.SUM,
					ownEvents.filter((event) => event.region === "ke"),
					start,
					end,
				),
			);
			const neighbourSum = await kit.internalAdapter.getMeterUsage(
				meters[1]!.id,
				neighbour.id,
				openPeriod.start,
				openPeriod.end,
			);
			expect(neighbourSum.measured_usage).toBe(
				referenceAggregate(
					UsageAggregation.SUM,
					[...storedNeighbour.values()],
					start,
					end,
				),
			);

			const product = await seedProduct();
			const prices = await Promise.all(
				[...meters, filtered].map((meter, index) =>
					seedMeteredPrice(product.id, meter.id, {
						unitAmount: 1,
						aggregation: aggregations[index] ?? UsageAggregation.SUM,
					}),
				),
			);
			const subscription = await subscribe(
				customer.id,
				prices.map((price) => ({ price_id: price.id, quantity: 1 })),
			);
			await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
			const invoice = await renew(subscription.id);
			const lines = await linesOf(invoice!.id);
			const amountByPrice = new Map(
				lines.map((line) => [line.price_id, line.amount]),
			);
			for (const [index, meter] of [...meters, filtered].entries()) {
				expect(amountByPrice.get(stripPrefix(prices[index]!.id))).toBe(
					expected.get(meter.id),
				);
			}
			expect(invoice!.subtotal).toBe(
				[...expected.values()].reduce((sum, value) => sum + value, 0),
			);
		}, 600_000);

		test("events exactly on period edges land in exactly one period across a month end", async () => {
			const eventName = `edge.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const price = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 1,
			});
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			const january = {
				start: new Date(Date.UTC(2026, 0, 31)),
				end: new Date(Date.UTC(2026, 1, 28)),
			};
			const february = {
				start: january.end,
				end: new Date(Date.UTC(2026, 2, 31)),
			};
			await setPeriod(subscription.id, january.start, january.end);
			const at = (ms: number) => new Date(ms);
			const external = customer.external_id!;
			const beforeStart = await recordEvent(
				external,
				eventName,
				{ quantity: 1 },
				at(january.start.getTime() - 1),
			);
			expect(beforeStart.id).toBeTruthy();
			await recordEvent(external, eventName, { quantity: 10 }, january.start);
			await recordEvent(
				external,
				eventName,
				{ quantity: 100 },
				at(january.end.getTime() - 1),
			);
			await recordEvent(external, eventName, { quantity: 1000 }, january.end);
			await recordEvent(
				external,
				eventName,
				{ quantity: 10_000 },
				at(february.end.getTime() - 1),
			);
			await recordEvent(
				external,
				eventName,
				{ quantity: 100_000 },
				february.end,
			);

			const first = await renewInto(subscription.id, january, february.end);
			const lateForJanuary = await expectApiError(() =>
				recordEvent(
					external,
					eventName,
					{ quantity: 7 },
					at(january.end.getTime() - 1),
				),
			);
			const second = await renewInto(
				subscription.id,
				february,
				new Date(Date.UTC(2026, 3, 30)),
			);

			expect(first!.subtotal).toBe(110);
			expect(second!.subtotal).toBe(11_000);
			expect(lateForJanuary.errorCode).toBe("TIMESTAMP_IN_INVOICED_PERIOD");
		});

		test("tiered, volume and package prices match a reference at every tier edge", async () => {
			const tiers: Tier[] = [
				{ up_to: 10, unit_amount: 100, flat_amount: 500 },
				{ up_to: 20, unit_amount: 50, flat_amount: 0 },
				{ up_to: null, unit_amount: 10, flat_amount: 100 },
			];
			const quantities = [0, 1, 9, 10, 11, 19, 20, 21, 1000];
			const eventName = `tier.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const graduated = await seedMeteredPrice(product.id, meter.id, {
				model: Model.TIERED,
				tiers,
			});
			const volume = await seedMeteredPrice(product.id, meter.id, {
				model: Model.VOLUME,
				tiers,
			});
			const packageUp = await seedMeteredPrice(product.id, meter.id, {
				model: Model.PACKAGE,
				unitAmount: 700,
				divideBy: 10,
				round: "UP",
			});
			const packageDown = await seedMeteredPrice(product.id, meter.id, {
				model: Model.PACKAGE,
				unitAmount: 700,
				divideBy: 10,
				round: "DOWN",
			});

			const cases = await Promise.all(
				quantities.map(async (quantity) => {
					const customer = await seedCustomer();
					const subscription = await subscribe(
						customer.id,
						[graduated, volume, packageUp, packageDown].map((price) => ({
							price_id: price.id,
							quantity: 1,
						})),
					);
					await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
					if (quantity > 0) {
						await recordEvent(
							customer.external_id!,
							eventName,
							{ quantity },
							insideOpenPeriod,
						);
					}
					const invoice = await renew(subscription.id);
					const lines = await linesOf(invoice!.id);
					return {
						quantity,
						amounts: Object.fromEntries(
							lines.map((line) => [line.price_id, line.amount]),
						),
					};
				}),
			);

			for (const { quantity, amounts } of cases) {
				expect({ quantity, amounts }).toEqual({
					quantity,
					amounts: {
						[stripPrefix(graduated.id)]: referenceTiered(
							Model.TIERED,
							quantity,
							tiers,
						),
						[stripPrefix(volume.id)]: referenceTiered(
							Model.VOLUME,
							quantity,
							tiers,
						),
						[stripPrefix(packageUp.id)]: Math.ceil(quantity / 10) * 700,
						[stripPrefix(packageDown.id)]: Math.floor(quantity / 10) * 700,
					},
				});
			}
		});

		test("a meter value above the integer limit is refused and cannot block renewal", async () => {
			const eventName = `big.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const price = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 1,
			});
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
			const external = customer.external_id!;

			const refused = await Promise.all(
				[INTEGER_MAX + 1, 3_000_000_000, Number.MAX_SAFE_INTEGER].map(
					(quantity) =>
						expectApiError(() =>
							recordEvent(external, eventName, { quantity }, insideOpenPeriod),
						),
				),
			);
			await recordEvent(
				external,
				eventName,
				{ quantity: INTEGER_MAX },
				insideOpenPeriod,
			);
			const invoice = await renew(subscription.id);

			expect(refused.map((error) => error.errorCode)).toEqual([
				"INVALID_METER_PROPERTY",
				"INVALID_METER_PROPERTY",
				"INVALID_METER_PROPERTY",
			]);
			expect(invoice!.subtotal).toBe(INTEGER_MAX);
		});

		test("usage and amounts above the 32-bit integer range bill in full on renewal", async () => {
			const cases = [
				{ unitAmount: 1, events: [INTEGER_MAX, INTEGER_MAX] },
				{ unitAmount: 100, events: [30_000_000] },
			];
			for (const { unitAmount, events } of cases) {
				const eventName = `wide.${next()}`;
				const meter = await seedMeter(UsageAggregation.SUM, eventName);
				const product = await seedProduct();
				const price = await seedMeteredPrice(product.id, meter.id, {
					unitAmount,
				});
				const customer = await seedCustomer();
				const subscription = await subscribe(customer.id, [
					{ price_id: price.id, quantity: 1 },
				]);
				await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
				for (const quantity of events) {
					await recordEvent(
						customer.external_id!,
						eventName,
						{ quantity },
						insideOpenPeriod,
					);
				}
				const usage = events.reduce((sum, quantity) => sum + quantity, 0);

				const invoice = await renew(subscription.id);
				const [line] = (await linesOf(invoice!.id)).filter(
					(row) => row.price_id === stripPrefix(price.id),
				);

				expect(usage * unitAmount).toBeGreaterThan(INTEGER_MAX);
				expect(invoice!.subtotal).toBe(usage * unitAmount);
				expect(invoice!.total).toBe(usage * unitAmount);
				expect(Number(line!.quantity)).toBe(usage);
				expect(Number(line!.amount)).toBe(usage * unitAmount);
			}
		});

		test("parallel renewals of one customer's subscriptions share a meter's credits without failing", async () => {
			const eventName = `shared.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const price = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 100,
			});
			const customer = await seedCustomer();
			const shared = createInternalAdapter(kit.adapter, {
				allowSharedMeterSubscriptions: true,
			});
			const subscriptions = [];
			for (let index = 0; index < 8; index++) {
				const subscription = await shared.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
				await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
				subscriptions.push(subscription);
			}
			await kit.internalAdapter.insertCustomerMeterCredit({
				customer_id: customer.id,
				meter_id: meter.id,
				amount: 25,
			});
			await recordEvent(
				customer.external_id!,
				eventName,
				{ quantity: 10 },
				insideOpenPeriod,
			);

			const results = await Promise.allSettled(
				subscriptions.map(async (subscription) => {
					await setPeriod(
						subscription.id,
						openPeriod.end,
						new Date(openPeriod.end.getTime() + 30 * DAY_MS),
					);
					return shared.createRenewalInvoice(subscription.id, openPeriod);
				}),
			);
			const failures = results.flatMap((result) =>
				result.status === "rejected" ? [String(result.reason)] : [],
			);
			const subtotals = results.flatMap((result) =>
				result.status === "fulfilled" ? [result.value!.subtotal] : [],
			);
			const credits = await creditState(customer.id, meter.id);

			expect(failures).toEqual([]);
			expect(credits).toEqual({ available: 0, consumed: 25, granted: 25 });
			expect(subtotals.reduce((sum, value) => sum + value, 0)).toBe(
				(8 * 10 - 25) * 100,
			);
		});

		test("two subscriptions that hand a meter over renew at the same moment and bill each event once", async () => {
			const eventName = `handover.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const metered = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 100,
			});
			const licensed = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 1_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const customer = await seedCustomer();
			const handedOverAt = new Date(openPeriod.start.getTime() + 15 * DAY_MS);
			await recordEvent(
				customer.external_id!,
				eventName,
				{ quantity: 10 },
				new Date(openPeriod.start.getTime() + 5 * DAY_MS),
			);
			await recordEvent(
				customer.external_id!,
				eventName,
				{ quantity: 7 },
				new Date(openPeriod.start.getTime() + 20 * DAY_MS),
			);

			const previous = await subscribe(customer.id, [
				{ price_id: licensed.id, quantity: 1 },
				{ price_id: metered.id, quantity: 1 },
			]);
			await setPeriod(previous.id, openPeriod.start, openPeriod.end);
			const handedOver = previous.items.find(
				(item) => item.price.id === metered.id,
			)!;
			await kit.internalAdapter.deleteSubscriptionItem(handedOver.id);
			await kit.pool.query(
				"update subscription_items set ended_at = $2 where id = $1",
				[stripPrefix(handedOver.id), handedOverAt],
			);
			const current = await subscribe(customer.id, [
				{ price_id: metered.id, quantity: 1 },
			]);
			await setPeriod(current.id, openPeriod.start, openPeriod.end);

			const invoices = await Promise.all(
				[previous.id, current.id].map((subscriptionId) =>
					runWithTransaction(
						kit.adapter,
						async () => {
							const period =
								await kit.internalAdapter.advanceSubscriptionPeriod(
									subscriptionId,
								);
							return kit.internalAdapter.createRenewalInvoice(
								subscriptionId,
								period!.ended_period,
							);
						},
						{ requireTransaction: true },
					),
				),
			);
			const usageLines = (
				await Promise.all(invoices.map((invoice) => linesOf(invoice!.id)))
			).map((lines) =>
				lines
					.filter((line) => line.price_id === stripPrefix(metered.id))
					.reduce((sum, line) => sum + line.quantity, 0),
			);

			expect(usageLines).toEqual([10, 7]);
		});

		test("fifty concurrent credit grants all land in the balance", async () => {
			const meter = await seedMeter(UsageAggregation.SUM, `grant.${next()}`);
			const customer = await seedCustomer();
			const amounts = Array.from({ length: 50 }, (_, index) => index + 1);

			await Promise.all(
				amounts.map((amount) =>
					kit.internalAdapter.insertCustomerMeterCredit({
						customer_id: customer.id,
						meter_id: meter.id,
						amount,
					}),
				),
			);
			const credits = await creditState(customer.id, meter.id);

			expect(credits).toEqual({
				available: 1275,
				consumed: 0,
				granted: 1275,
			});
		});

		test("twenty racing renewals of one period create one invoice and consume credits once", async () => {
			const eventName = `race.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const price = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 100,
			});
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
			await kit.internalAdapter.insertCustomerMeterCredit({
				customer_id: customer.id,
				meter_id: meter.id,
				amount: 4,
			});
			await recordEvent(
				customer.external_id!,
				eventName,
				{ quantity: 10 },
				insideOpenPeriod,
			);
			const periodEnd = Math.floor(openPeriod.end.getTime() / 1000);
			await setPeriod(
				subscription.id,
				openPeriod.start,
				new Date(periodEnd * 1000),
			);

			const advanced = await Promise.allSettled(
				Array.from({ length: 20 }, () =>
					runWithTransaction(kit.adapter, async () => {
						const period = await kit.internalAdapter.advanceSubscriptionPeriod(
							subscription.id,
							{
								expectedStatuses: [SubscriptionStatus.ACTIVE],
								expectedPeriodEnd: periodEnd,
							},
						);
						if (!period) return null;
						return kit.internalAdapter.createRenewalInvoice(subscription.id, {
							start: openPeriod.start,
							end: new Date(periodEnd * 1000),
						});
					}),
				),
			);
			const replayed = await Promise.allSettled(
				Array.from({ length: 20 }, () =>
					kit.internalAdapter.createRenewalInvoice(subscription.id, {
						start: openPeriod.start,
						end: new Date(periodEnd * 1000),
					}),
				),
			);
			expect(
				[...advanced, ...replayed].flatMap((result) =>
					result.status === "rejected" ? [String(result.reason)] : [],
				),
			).toEqual([]);
			const invoices = (await invoicesOf(subscription.id)).filter(
				(invoice) => invoice.subtotal > 0,
			);
			const credits = await creditState(customer.id, meter.id);

			expect(invoices.map((invoice) => invoice.subtotal)).toEqual([600]);
			expect(credits).toEqual({ available: 0, consumed: 4, granted: 4 });
		});

		test("ten racing immediate cancels bill the final period's usage once", async () => {
			const eventName = `cancel.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const price = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 100,
			});
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			await setPeriod(
				subscription.id,
				new Date(Date.now() - 10 * DAY_MS),
				new Date(Date.now() + 20 * DAY_MS),
			);
			const external = customer.external_id!;
			await recordEvent(
				external,
				eventName,
				{ quantity: 7 },
				new Date(Date.now() - DAY_MS),
			);
			await recordEvent(
				external,
				eventName,
				{ quantity: 50 },
				new Date(Date.now() + DAY_MS),
			);

			const results = await Promise.allSettled(
				Array.from({ length: 10 }, () =>
					runWithTransaction(kit.adapter, () =>
						kit.internalAdapter.cancelSubscription(subscription.id, {
							cancel_at_period_end: false,
							prorate: false,
						}),
					),
				),
			);
			const late = await expectApiError(() =>
				recordEvent(
					external,
					eventName,
					{ quantity: 3 },
					new Date(Date.now() - DAY_MS),
				),
			);
			const closing = (await invoicesOf(subscription.id)).filter(
				(invoice) => invoice.subtotal > 0,
			);

			expect(
				results.filter(
					(result) => result.status === "fulfilled" && result.value !== null,
				),
			).toHaveLength(1);
			expect(closing.map((invoice) => invoice.subtotal)).toEqual([700]);
			expect(late.errorCode).toBe("TIMESTAMP_IN_INVOICED_PERIOD");
		});

		test("one request key records one event per event name, and replays of each stay single", async () => {
			const tokens = `tokens.${next()}`;
			const requests = `requests.${next()}`;
			const tokenMeter = await seedMeter(UsageAggregation.SUM, tokens);
			const requestMeter = await seedMeter(UsageAggregation.COUNT, requests);
			const customer = await seedCustomer();
			const external = customer.external_id!;
			const keys = Array.from({ length: 25 }, (_, index) => `req-${index}`);

			await Promise.all(
				keys.flatMap((key) =>
					[0, 1, 2].flatMap(() => [
						recordEvent(
							external,
							tokens,
							{ quantity: 4 },
							insideOpenPeriod,
							key,
						),
						recordEvent(external, requests, {}, insideOpenPeriod, key),
					]),
				),
			);
			const usage = await Promise.all(
				[tokenMeter, requestMeter].map((meter) =>
					kit.internalAdapter.getMeterUsage(
						meter.id,
						customer.id,
						openPeriod.start,
						openPeriod.end,
					),
				),
			);

			expect(usage.map((meter) => meter.measured_usage)).toEqual([100, 25]);
		});

		test("an event sent while the renewal transaction is open is billed or refused, never lost", async () => {
			const eventName = `inflight.${next()}`;
			const meter = await seedMeter(UsageAggregation.SUM, eventName);
			const product = await seedProduct();
			const price = await seedMeteredPrice(product.id, meter.id, {
				unitAmount: 100,
			});
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			const periodEnd = Math.floor(openPeriod.end.getTime() / 1000);
			const closed = {
				start: openPeriod.start,
				end: new Date(periodEnd * 1000),
			};
			await setPeriod(subscription.id, closed.start, closed.end);
			const storage = await getCurrentDBAdapterAsyncLocalStorage();
			let inflight: Promise<Error | null> = Promise.resolve(null);

			const invoice = await runWithTransaction(kit.adapter, async () => {
				await kit.internalAdapter.advanceSubscriptionPeriod(subscription.id, {
					expectedStatuses: [SubscriptionStatus.ACTIVE],
					expectedPeriodEnd: periodEnd,
				});
				const renewal = await kit.internalAdapter.createRenewalInvoice(
					subscription.id,
					closed,
				);
				inflight = (async () => {
					try {
						await storage.exit(() =>
							recordEvent(
								customer.external_id!,
								eventName,
								{ quantity: 9 },
								new Date(closed.end.getTime() - 1000),
							),
						);
						return null;
					} catch (error) {
						return error instanceof Error ? error : new Error(String(error));
					}
				})();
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
			const closedUsage = await kit.internalAdapter.getMeterUsage(
				meter.id,
				customer.id,
				closed.start,
				closed.end,
			);

			expect(outcome).toBeInstanceOf(ApiError);
			expect(outcome).toMatchObject({
				errorCode: "TIMESTAMP_IN_INVOICED_PERIOD",
			});
			expect(closedUsage.measured_usage * 100).toBe(invoice!.subtotal);
		});

		test("a usage record dated in an already invoiced period is refused", async () => {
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
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
			const itemId = subscription.items[0]!.id;
			const report = (quantity: number, at: Date) =>
				kit.internalAdapter.createUsageRecord({
					subscription_item_id: itemId,
					quantity,
					recorded_at: Math.floor(at.getTime() / 1000),
					idempotency_key: randomUUID(),
				});
			await report(4, insideOpenPeriod);
			const first = await renew(subscription.id);

			const late = await expectApiError(() => report(9, insideOpenPeriod));
			const current = await report(2, new Date());
			const second = await renewInto(
				subscription.id,
				{
					start: openPeriod.end,
					end: new Date(openPeriod.end.getTime() + 30 * DAY_MS),
				},
				new Date(openPeriod.end.getTime() + 60 * DAY_MS),
			);

			expect(first!.subtotal).toBe(100 + 400);
			expect(late.errorCode).toBe("RECORDED_AT_IN_INVOICED_PERIOD");
			expect(late.statusCode).toBe(400);
			expect(current.quantity).toBe(2);
			expect(second!.subtotal).toBe(100 + 200);
		});

		test("a year of seeded usage, credits and a mid-period cancel bills what a reference model owes", async () => {
			const random = seeded(4_242);
			const tiers: Tier[] = [
				{ up_to: 1000, unit_amount: 5, flat_amount: 0 },
				{ up_to: 5000, unit_amount: 3, flat_amount: 2000 },
				{ up_to: null, unit_amount: 1, flat_amount: 0 },
			];
			const tokens = `tokens.${next()}`;
			const requests = `requests.${next()}`;
			const tokenMeter = await seedMeter(UsageAggregation.SUM, tokens);
			const requestMeter = await seedMeter(UsageAggregation.COUNT, requests);
			const product = await seedProduct();
			const tokenPrice = await seedMeteredPrice(product.id, tokenMeter.id, {
				model: Model.TIERED,
				tiers,
			});
			const requestPrice = await seedMeteredPrice(product.id, requestMeter.id, {
				unitAmount: 2,
				aggregation: UsageAggregation.COUNT,
			});
			const customer = await seedCustomer();
			const external = customer.external_id!;
			const subscription = await subscribe(customer.id, [
				{ price_id: tokenPrice.id, quantity: 1 },
				{ price_id: requestPrice.id, quantity: 1 },
			]);

			const now = Date.now();
			const boundaries = Array.from({ length: 13 }, (_, index) => {
				const date = new Date(now);
				return Date.UTC(
					date.getUTCFullYear(),
					date.getUTCMonth() - 13 + index,
					1,
				);
			});
			let creditBalance = 0;
			const billed: number[] = [];
			const owed: number[] = [];
			const settle = (tokenUsage: number, requestCount: number) => {
				const credited = Math.min(creditBalance, tokenUsage);
				creditBalance -= credited;
				return (
					referenceTiered(Model.TIERED, tokenUsage - credited, tiers) +
					requestCount * 2
				);
			};
			const ingest = async (start: number, end: number) => {
				let tokenUsage = 0;
				let requestCount = 0;
				const sends: Array<() => Promise<void>> = [];
				const count = 8 + Math.floor(random() * 24);
				for (let index = 0; index < count; index++) {
					const timestamp =
						[start, end - 1][index] ??
						start + Math.floor(random() * (end - start));
					const quantity = Math.floor(random() * 300);
					const key = `${start}-${index}`;
					tokenUsage += quantity;
					requestCount += 1;
					const send = async () => {
						await Promise.all([
							recordEvent(
								external,
								tokens,
								{ quantity },
								new Date(timestamp),
								key,
							),
							recordEvent(external, requests, {}, new Date(timestamp), key),
						]);
					};
					sends.push(send);
					if (random() < 0.2) sends.push(send);
				}
				await inBatches(sends, 16, (send) => send());
				return { tokenUsage, requestCount };
			};

			for (let month = 0; month < 11; month++) {
				const start = boundaries[month]!;
				const end = boundaries[month + 1]!;
				await setPeriod(subscription.id, new Date(start), new Date(end));
				if (random() < 0.5) {
					const amount = 1 + Math.floor(random() * 4000);
					creditBalance += amount;
					await kit.internalAdapter.insertCustomerMeterCredit({
						customer_id: customer.id,
						meter_id: tokenMeter.id,
						amount,
					});
				}
				const usage = await ingest(start, end);
				owed.push(settle(usage.tokenUsage, usage.requestCount));
				const invoice = await renewInto(
					subscription.id,
					{ start: new Date(start), end: new Date(end) },
					new Date(boundaries[month + 2]!),
				);
				billed.push(invoice?.subtotal ?? 0);
				const late = await expectApiError(() =>
					recordEvent(external, tokens, { quantity: 1 }, new Date(end - 1)),
				);
				expect(late.errorCode).toBe("TIMESTAMP_IN_INVOICED_PERIOD");
			}

			const finalStart = boundaries[11]!;
			await setPeriod(
				subscription.id,
				new Date(finalStart),
				new Date(now + 20 * DAY_MS),
			);
			const finalUsage = await ingest(finalStart, now - 60_000);
			owed.push(settle(finalUsage.tokenUsage, finalUsage.requestCount));
			await runWithTransaction(kit.adapter, () =>
				kit.internalAdapter.cancelSubscription(subscription.id, {
					cancel_at_period_end: false,
					prorate: false,
				}),
			);
			const closing = (await invoicesOf(subscription.id)).at(-1);
			billed.push(closing?.subtotal ?? 0);
			const credits = await creditState(customer.id, tokenMeter.id);

			expect(billed).toEqual(owed);
			expect(credits.available).toBe(creditBalance);
			expect(credits.granted - credits.consumed).toBe(credits.available);
		}, 120_000);
	},
);
