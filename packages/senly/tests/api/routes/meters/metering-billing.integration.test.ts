import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	TaxBehavior,
	TransformQuantityRound,
	UsageAggregation,
} from "@senly/shared";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	meterCreateSchema,
	meterUpdateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	usageEventCreateSchema,
} from "@/core/schemas";
import { billingFuzzSeed } from "@/test-support/billing-fuzz";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

type LineRow = {
	description: string;
	currency: Currency;
	quantity: string;
	unit_amount: number;
	amount: string;
};

describe.skipIf(skip !== null)("metered billing (real PostgreSQL)", () => {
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
			email: `metering-${next()}@example.com`,
			first_name: "Njeri",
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

	const seedMeteredPrice = (
		productId: string,
		meterId: string,
		unitAmount: number,
	) =>
		kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: productId,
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

	const seedTieredPrice = async (productId: string) => {
		const price = await kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: productId,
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
		items: Array<{ price_id: string; quantity: number }>,
	) =>
		kit.internalAdapter.createSubscription({
			customer_id: customerId,
			items,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});

	const openPeriod = {
		start: new Date(Date.now() - 30 * DAY_MS),
		end: new Date(Date.now() - 60_000),
	};

	const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
		kit.pool.query(
			"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = least(billing_cycle_anchor, $2) where id = $1",
			[stripPrefix(subscriptionId), start, end],
		);

	const closePeriod = async (
		subscriptionId: string,
		period = openPeriod,
		nextEnd = new Date(period.end.getTime() + 30 * DAY_MS),
	) => {
		await setPeriod(subscriptionId, period.end, nextEnd);
		const invoice = await kit.internalAdapter.createRenewalInvoice(
			subscriptionId,
			period,
		);
		if (!invoice) throw new Error("renewal created no invoice");
		const { rows } = await kit.pool.query<LineRow>(
			"select description, currency, quantity, unit_amount, amount from invoice_line_items where invoice_id = $1 order by amount desc",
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
		idempotencyKey = `usage-${randomUUID()}`,
	) =>
		kit.internalAdapter.createUsageEvent({
			...usageEventCreateSchema.parse({
				external_customer_id: externalId,
				event_name: eventName,
				properties: { quantity },
				idempotency_key: idempotencyKey,
				timestamp,
			}),
			timestamp,
		});

	const expectApiError = async (operation: () => Promise<object>) => {
		try {
			await operation();
		} catch (error) {
			if (error instanceof ApiError) return error;
			throw error;
		}
		throw new Error("Expected ApiError");
	};

	test("a licensed TIERED price bills its quantity through the tiers", async () => {
		const product = await seedProduct();
		const price = await seedTieredPrice(product.id);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, [
			{ price_id: price.id, quantity: 12 },
		]);
		await setPeriod(subscription.id, openPeriod.start, openPeriod.end);

		const { rows: first } = await kit.pool.query<{ subtotal: string }>(
			"select subtotal from invoices where subscription_id = $1",
			[stripPrefix(subscription.id)],
		);
		const renewal = await closePeriod(subscription.id);

		expect(Number(first[0]?.subtotal)).toBe(1100);
		expect(renewal.invoice.subtotal).toBe(1100);
	});

	test("usage records reported for a TIERED price are billed at renewal", async () => {
		const product = await seedProduct();
		const price = await seedTieredPrice(product.id);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, [
			{ price_id: price.id, quantity: 1 },
		]);
		await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
		const itemId = subscription.items[0]!.id;
		for (const quantity of [8, 12]) {
			await kit.internalAdapter.createUsageRecord({
				subscription_item_id: itemId,
				quantity,
				recorded_at: Math.floor((Date.now() - 3_600_000) / 1000),
				idempotency_key: randomUUID(),
			});
		}

		const renewal = await closePeriod(subscription.id);

		expect(renewal.lines.map((line) => line.amount)).toEqual([1500, 100]);
		expect(renewal.invoice.subtotal).toBe(1600);
	});

	test("meter credits are consumed once per meter and shared across its lines", async () => {
		const product = await seedProduct();
		const meter = await seedMeter();
		const perCall = await seedMeteredPrice(product.id, meter.id, 100);
		const fee = await seedMeteredPrice(product.id, meter.id, 10);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, [
			{ price_id: perCall.id, quantity: 1 },
			{ price_id: fee.id, quantity: 1 },
		]);
		await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
		await kit.internalAdapter.insertCustomerMeterCredit({
			customer_id: customer.id,
			meter_id: meter.id,
			amount: 10,
		});
		await recordEvent(
			customer.external_id!,
			meter.event_name,
			10,
			new Date(Date.now() - 3_600_000),
		);

		const renewal = await closePeriod(subscription.id);
		const { rows: consumed } = await kit.pool.query<{ total: string }>(
			"select coalesce(sum(amount), 0) as total from customer_meter_credit_consumptions where invoice_id = $1",
			[stripPrefix(renewal.invoice.id)],
		);

		expect([100, 1000]).toContain(renewal.invoice.subtotal);
		expect(Number(consumed[0]?.total)).toBe(10);
	});

	const renewalThatSpentCredits = async (credits: number) => {
		const product = await seedProduct();
		const meter = await seedMeter();
		const price = await seedMeteredPrice(product.id, meter.id, 100);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, [
			{ price_id: price.id, quantity: 1 },
		]);
		await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
		if (credits > 0) {
			await kit.internalAdapter.insertCustomerMeterCredit({
				customer_id: customer.id,
				meter_id: meter.id,
				amount: credits,
			});
		}
		await recordEvent(
			customer.external_id!,
			meter.event_name,
			10,
			new Date(Date.now() - 3_600_000),
		);
		const renewal = await closePeriod(subscription.id);
		return { customer, meter, invoice: renewal.invoice };
	};

	const availableCredits = async (customerId: string, meterId: string) => {
		const { rows } = await kit.pool.query<{ available: string }>(
			"select available from customer_meter_credit_balances where customer_id = $1 and meter_id = $2",
			[stripPrefix(customerId), stripPrefix(meterId)],
		);
		return Number(rows[0]?.available ?? 0);
	};

	const creditAdjustments = async (customerId: string) => {
		const { rows } = await kit.pool.query<{ amount: string; reason: string }>(
			"select amount, reason from customer_meter_credit_adjustments where customer_id = $1",
			[stripPrefix(customerId)],
		);
		return rows.map(({ amount, reason }) => ({
			amount: Number(amount),
			reason,
		}));
	};

	test("voiding an invoice gives back the meter credits it consumed", async () => {
		const { customer, meter, invoice } = await renewalThatSpentCredits(4);
		expect(await availableCredits(customer.id, meter.id)).toBe(0);

		const voided = await kit.internalAdapter.voidInvoice(invoice.id);

		expect(voided?.status).toBe("VOID");
		expect(await availableCredits(customer.id, meter.id)).toBe(4);
		expect(await creditAdjustments(customer.id)).toEqual([
			{ amount: 4, reason: "invoice_voided" },
		]);
	});

	test("12 concurrent voids of one invoice give its credits back once", async () => {
		const { customer, meter, invoice } = await renewalThatSpentCredits(4);

		const results = await Promise.all(
			Array.from({ length: 12 }, () =>
				kit.internalAdapter.voidInvoice(invoice.id),
			),
		);

		expect(results.filter((result) => result?.status === "VOID")).toHaveLength(
			1,
		);
		expect(await availableCredits(customer.id, meter.id)).toBe(4);
		expect(await creditAdjustments(customer.id)).toEqual([
			{ amount: 4, reason: "invoice_voided" },
		]);
	});

	test("voiding an invoice that spent no credits leaves the balance alone", async () => {
		const { customer, meter, invoice } = await renewalThatSpentCredits(0);

		await kit.internalAdapter.voidInvoice(invoice.id);

		expect(await availableCredits(customer.id, meter.id)).toBe(0);
		expect(await creditAdjustments(customer.id)).toEqual([]);
	});

	test("a zero-usage metered line stores quantity 0", async () => {
		const product = await seedProduct();
		const meter = await seedMeter();
		const price = await seedMeteredPrice(product.id, meter.id, 100);
		const customer = await seedCustomer();
		const subscription = await subscribe(customer.id, [
			{ price_id: price.id, quantity: 1 },
		]);
		await setPeriod(subscription.id, openPeriod.start, openPeriod.end);

		const renewal = await closePeriod(subscription.id);

		expect(renewal.lines).toMatchObject([{ quantity: 0, amount: 0 }]);
	});

	describe("PACKAGE prices", () => {
		const packageBody = (productId: string, meterId: string) => ({
			product_id: productId,
			meter_id: meterId,
			unit_amount: 500,
			currency: Currency.KES,
			type: Price.METERED,
			pricing_model: Model.PACKAGE,
			billing_interval: "MONTH",
			billing_interval_count: 1,
		});

		test("a PACKAGE price without a package size is refused", async () => {
			const product = await seedProduct();
			const meter = await seedMeter();
			const body = packageBody(product.id, meter.id);

			expect(priceCreateSchema.safeParse(body).success).toBe(false);
			await expect(
				kit.internalAdapter.createPrice({
					...body,
					active: true,
					tax_behavior: TaxBehavior.EXCLUSIVE,
				}),
			).rejects.toThrow();
		});

		test("a PACKAGE price bills per started package", async () => {
			const product = await seedProduct();
			const meter = await seedMeter();
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					...packageBody(product.id, meter.id),
					transform_quantity: { divide_by: 100 },
				}),
			);
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				250,
				new Date(Date.now() - 3_600_000),
			);

			const renewal = await closePeriod(subscription.id);

			expect(renewal.invoice.subtotal).toBe(1500);
		});

		test("renewals bill each event once and round only the usage left after meter credits", async () => {
			const event = fc.record({
				quantity: fc.integer({ min: 0, max: 10_000 }),
				replay: fc.boolean(),
			});
			const scenario = fc.record({
				currency: fc.constantFrom(Currency.KES, Currency.USD),
				unitAmount: fc.integer({ min: 1, max: 100_000 }),
				divideBy: fc.integer({ min: 1, max: 5_000 }),
				round: fc.constantFrom(...Object.values(TransformQuantityRound)),
				credits: fc.integer({ min: 0, max: 20_000 }),
				months: fc.array(fc.array(event, { maxLength: 6 }), {
					minLength: 2,
					maxLength: 3,
				}),
			});
			const monthStart = (month: number) => new Date(Date.UTC(2026, month, 1));
			await fc.assert(
				fc.asyncProperty(
					scenario,
					async ({
						currency,
						unitAmount,
						divideBy,
						round,
						credits,
						months,
					}) => {
						const product = await seedProduct();
						const meter = await seedMeter();
						const price = await kit.internalAdapter.createPrice(
							priceCreateSchema.parse({
								...packageBody(product.id, meter.id),
								currency,
								unit_amount: unitAmount,
								transform_quantity: { divide_by: divideBy, round },
							}),
						);
						const customer = await seedCustomer();
						const subscription = await subscribe(customer.id, [
							{ price_id: price.id, quantity: 1 },
						]);
						await setPeriod(subscription.id, monthStart(0), monthStart(1));
						if (credits > 0) {
							await kit.internalAdapter.insertCustomerMeterCredit({
								customer_id: customer.id,
								meter_id: meter.id,
								amount: credits,
							});
						}
						let remaining = credits;
						const size = BigInt(divideBy);
						const bias = { UP: size - 1n, DOWN: 0n, NEAREST: size / 2n }[round];
						for (const [month, events] of months.entries()) {
							const period = {
								start: monthStart(month),
								end: monthStart(month + 1),
							};
							let usage = 0;
							for (const [index, { quantity, replay }] of events.entries()) {
								const timestamp = new Date(
									period.start.getTime() + index * DAY_MS,
								);
								const send = () =>
									recordEvent(
										customer.external_id!,
										meter.event_name,
										quantity,
										timestamp,
										`usage-${month}-${index}`,
									);
								const stored = await send();
								if (replay) expect((await send()).id).toBe(stored.id);
								usage += quantity;
							}
							const used = Math.min(remaining, usage);
							remaining -= used;
							const quantity = Number((BigInt(usage - used) + bias) / size);
							const total = quantity * unitAmount;
							const { invoice, lines } = await closePeriod(
								subscription.id,
								period,
								monthStart(month + 2),
							);
							expect(invoice).toMatchObject({
								currency,
								subtotal: total,
								total,
							});
							expect(lines).toMatchObject([
								{ currency, quantity, amount: total },
							]);
							expect(await availableCredits(customer.id, meter.id)).toBe(
								remaining,
							);
						}
					},
				),
				{ seed: billingFuzzSeed(75623), numRuns: 48 },
			);
		}, 120_000);
	});

	describe("meter updates", () => {
		test("a meter used by a price keeps its billing fields", async () => {
			const product = await seedProduct();
			const meter = await seedMeter();
			await seedMeteredPrice(product.id, meter.id, 100);

			const error = await expectApiError(() =>
				kit.internalAdapter.updateMeter(
					meter.id,
					meterUpdateSchema.parse({
						aggregation: UsageAggregation.MAX,
						aggregation_property: "quantity",
					}),
				),
			);
			const renamed = await kit.internalAdapter.updateMeter(
				meter.id,
				meterUpdateSchema.parse({
					name: "Renamed",
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
				}),
			);

			expect(error.errorCode).toBe("METER_IN_USE");
			expect(error.statusCode).toBe(409);
			expect(renamed.name).toBe("Renamed");
			expect(renamed.aggregation).toBe(UsageAggregation.SUM);
		});

		test("a meter no price uses can still change its aggregation", async () => {
			const meter = await seedMeter();

			const updated = await kit.internalAdapter.updateMeter(
				meter.id,
				meterUpdateSchema.parse({
					aggregation: UsageAggregation.MAX,
					aggregation_property: "quantity",
				}),
			);

			expect(updated.aggregation).toBe(UsageAggregation.MAX);
		});
	});

	describe("meter events", () => {
		test("an event dated in an already invoiced period is refused", async () => {
			const product = await seedProduct();
			const meter = await seedMeter();
			const price = await seedMeteredPrice(product.id, meter.id, 100);
			const customer = await seedCustomer();
			const subscription = await subscribe(customer.id, [
				{ price_id: price.id, quantity: 1 },
			]);
			await setPeriod(subscription.id, openPeriod.start, openPeriod.end);
			await recordEvent(
				customer.external_id!,
				meter.event_name,
				3,
				new Date(Date.now() - 3_600_000),
			);
			await closePeriod(subscription.id);

			const error = await expectApiError(() =>
				recordEvent(
					customer.external_id!,
					meter.event_name,
					9,
					new Date(Date.now() - 2 * 3_600_000),
				),
			);
			const current = await recordEvent(
				customer.external_id!,
				meter.event_name,
				9,
				new Date(),
			);

			expect(error.errorCode).toBe("TIMESTAMP_IN_INVOICED_PERIOD");
			expect(error.statusCode).toBe(400);
			expect(current.id).toMatch(/^uev_/);
		});

		test("the same idempotency key from two customers records both events", async () => {
			const meter = await seedMeter();
			const first = await seedCustomer();
			const second = await seedCustomer();
			const key = `req-${randomUUID()}`;

			const a = await recordEvent(
				first.external_id!,
				meter.event_name,
				3,
				new Date(),
				key,
			);
			const b = await recordEvent(
				second.external_id!,
				meter.event_name,
				5,
				new Date(),
				key,
			);
			const replay = await recordEvent(
				second.external_id!,
				meter.event_name,
				5,
				new Date(),
				key,
			);

			expect(b.id).not.toBe(a.id);
			expect(b.customer_id).not.toBe(a.customer_id);
			expect(replay.id).toBe(b.id);
		});
	});
});
