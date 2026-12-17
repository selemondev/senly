import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	Model,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	discountCreateRequestSchema,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

type InvoiceRow = {
	id: string;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
	amount_due: number;
	description: string | null;
	period_start: Date;
};

type LineRow = {
	amount: number;
	discount_amount: number;
	tax_amount: number;
};

type Int8Text<T, K extends keyof T> = Omit<T, K> & Record<K, string>;

const invoiceRow = (
	row: Int8Text<
		InvoiceRow,
		"subtotal" | "discount" | "tax" | "total" | "amount_due"
	>,
): InvoiceRow => ({
	...row,
	subtotal: Number(row.subtotal),
	discount: Number(row.discount),
	tax: Number(row.tax),
	total: Number(row.total),
	amount_due: Number(row.amount_due),
});

describe.skipIf(skip !== null)(
	"subscription invoice pricing (real PostgreSQL)",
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
			return `${Date.now()}-${seq}`;
		};

		const seedCustomer = () => {
			const key = next();
			return kit.internalAdapter.createCustomer({
				email: `pricing-${key}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedProduct = (tax?: number) =>
			kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
					tax,
				}),
			);

		const seedPrice = (productId: string, unitAmount: number) =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);

		const seedMeteredPrice = async (productId: string, unitAmount: number) => {
			const key = next();
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${key}`,
					slug: `calls_${key.replace("-", "_")}`,
					event_name: `calls.${key}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					meter_id: meter.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.METERED,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedDiscount = (options: {
			type: Discount;
			value: number;
			duration: DiscountDuration;
			durationInMonths?: number;
			productIds?: string[];
		}) =>
			kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `CODE${next().replace("-", "")}`,
					...(options.type === Discount.PERCENTAGE
						? { percent_off: options.value }
						: { amount_off: options.value, currency: Currency.KES }),
					minimum_amount: 0,
					maximum_discount_amount: 0,
					duration: options.duration,
					duration_in_months: options.durationInMonths,
					applies_to_all_products: !options.productIds,
					product_ids: options.productIds,
					applies_to_all_prices: true,
				}),
			);

		const subscribe = async (options: {
			items: Array<{ price_id: string; quantity: number }>;
			discountId?: string;
			trialDays?: number;
		}) => {
			const customer = await seedCustomer();
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: options.items,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
				discount_id: options.discountId,
				trial_period_days: options.trialDays,
			});
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<Parameters<typeof invoiceRow>[0]>(
				`select id, subtotal, discount, tax, total, amount_due, description, period_start
				 from invoices where subscription_id = $1 order by created_at`,
				[stripPrefix(subscriptionId)],
			);
			return rows.map(invoiceRow);
		};

		const linesOf = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<Int8Text<LineRow, keyof LineRow>>(
				"select amount, discount_amount, tax_amount from invoice_line_items where invoice_id = $1 order by amount desc",
				[invoiceId],
			);
			return rows.map((row): LineRow => ({
				amount: Number(row.amount),
				discount_amount: Number(row.discount_amount),
				tax_amount: Number(row.tax_amount),
			}));
		};

		const redemptionsOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ count: string }>(
				"select count(*) from discount_redemptions where subscription_id = $1",
				[stripPrefix(subscriptionId)],
			);
			return Number(rows[0]?.count ?? 0);
		};

		const setPeriod = (
			subscriptionId: string,
			start: Date,
			end: Date,
			status?: SubscriptionStatus,
		) =>
			kit.pool.query(
				`update subscriptions set current_period_start = $2, current_period_end = $3,
				 status = coalesce($4, status) where id = $1`,
				[stripPrefix(subscriptionId), start, end, status ?? null],
			);

		const renew = async (subscriptionId: string) => {
			const period =
				await kit.internalAdapter.advanceSubscriptionPeriod(subscriptionId);
			if (!period) throw new Error("renewal advanced no period");
			const invoice =
				await kit.internalAdapter.createRenewalInvoice(subscriptionId);
			if (!invoice) throw new Error("renewal created no invoice");
			const { rows } = await kit.pool.query<Parameters<typeof invoiceRow>[0]>(
				`select id, subtotal, discount, tax, total, amount_due, description, period_start
				 from invoices where id = $1`,
				[stripPrefix(invoice.id)],
			);
			return invoiceRow(rows[0]!);
		};

		const midPeriod = (subscriptionId: string, elapsedDays: number) =>
			setPeriod(
				subscriptionId,
				new Date(Date.now() - elapsedDays * DAY_MS),
				new Date(Date.now() + (30 - elapsedDays) * DAY_MS),
			);

		const billedMidPeriod = async (
			subscriptionId: string,
			invoiceId: string,
			elapsedDays: number,
		) => {
			const start = new Date(Date.now() - elapsedDays * DAY_MS);
			await setPeriod(
				subscriptionId,
				start,
				new Date(start.getTime() + 30 * DAY_MS),
			);
			await kit.pool.query(
				"update invoices set period_start = $2 where id = $1",
				[stripPrefix(invoiceId), start],
			);
		};

		const pendingProration = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				pending_proration_adjustment: number;
			}>(
				"select pending_proration_adjustment::int as pending_proration_adjustment from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			return rows[0]!.pending_proration_adjustment;
		};

		const endTrial = async (subscriptionId: string) => {
			const period = await kit.internalAdapter.advanceSubscriptionPeriod(
				subscriptionId,
				{
					expectedStatuses: [SubscriptionStatus.TRIALING],
					newStatus: SubscriptionStatus.ACTIVE,
				},
			);
			expect(period).not.toBeNull();
			await kit.internalAdapter.createRenewalInvoice(subscriptionId);
			return (await invoicesOf(subscriptionId)).at(-1)!;
		};

		describe("tax", () => {
			test("renewal invoice charges the product tax like the first invoice", async () => {
				const product = await seedProduct(16);
				const price = await seedPrice(product.id, 10_000);
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
				});

				const [first] = await invoicesOf(subscription.id);
				const renewal = await renew(subscription.id);

				expect(first).toMatchObject({ tax: 1600, total: 11_600 });
				expect(renewal).toMatchObject({
					subtotal: 10_000,
					tax: 1600,
					total: 11_600,
					amount_due: 11_600,
				});
				expect(await linesOf(renewal.id)).toEqual([
					{ amount: 10_000, discount_amount: 0, tax_amount: 1600 },
				]);
			});

			test("trial-to-paid invoice charges the product tax", async () => {
				const product = await seedProduct(16);
				const price = await seedPrice(product.id, 10_000);
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
					trialDays: 14,
				});

				const invoice = await endTrial(subscription.id);

				expect(invoice).toMatchObject({
					subtotal: 10_000,
					tax: 1600,
					total: 11_600,
				});
			});

			test("upgrade proration invoice charges product tax", async () => {
				const product = await seedProduct(16);
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 20_000);
				const subscription = await subscribe({
					items: [{ price_id: basic.id, quantity: 1 }],
				});
				await midPeriod(subscription.id, 15);

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const proration = (await invoicesOf(subscription.id)).at(-1)!;
				expect(proration).toMatchObject({
					description: "Proration adjustment",
					subtotal: 5000,
					tax: 800,
					total: 5800,
					amount_due: 5800,
				});
				expect(await linesOf(proration.id)).toEqual([
					{ amount: 5000, discount_amount: 0, tax_amount: 800 },
				]);
			});

			test("resume proration invoice charges product tax", async () => {
				const product = await seedProduct(16);
				const price = await seedPrice(product.id, 10_000);
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
				});
				await kit.internalAdapter.pauseSubscription(subscription.id);
				await midPeriod(subscription.id, 15);

				await kit.internalAdapter.resumeSubscription(subscription.id, {
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const proration = (await invoicesOf(subscription.id)).at(-1)!;
				expect(proration).toMatchObject({
					description: "Proration adjustment on resume",
					subtotal: 5000,
					tax: 800,
					total: 5800,
				});
			});

			test("a deferred upgrade's VAT is charged on the renewal invoice", async () => {
				const product = await seedProduct(16);
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 20_000);
				const subscription = await subscribe({
					items: [{ price_id: basic.id, quantity: 1 }],
				});
				await midPeriod(subscription.id, 15);

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				});
				const renewal = await renew(subscription.id);

				expect(renewal).toMatchObject({
					subtotal: 25_000,
					tax: 4000,
					total: 29_000,
				});
				expect(await linesOf(renewal.id)).toEqual([
					{ amount: 20_000, discount_amount: 0, tax_amount: 3200 },
					{ amount: 5000, discount_amount: 0, tax_amount: 800 },
				]);
				const { rows } = await kit.pool.query<{
					pending_proration_adjustment: number;
					pending_proration_tax: number;
				}>(
					"select pending_proration_adjustment::int as pending_proration_adjustment, pending_proration_tax::int as pending_proration_tax from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]).toEqual({
					pending_proration_adjustment: 0,
					pending_proration_tax: 0,
				});
			});

			test("tax is rounded half-up once per invoice, not floored per line", async () => {
				const product = await seedProduct(16);
				const first = await seedPrice(product.id, 1299);
				const second = await seedPrice(product.id, 1299);
				const subscription = await subscribe({
					items: [
						{ price_id: first.id, quantity: 1 },
						{ price_id: second.id, quantity: 1 },
					],
				});

				const [invoice] = await invoicesOf(subscription.id);
				const lines = await linesOf(invoice!.id);

				expect(invoice).toMatchObject({
					subtotal: 2598,
					tax: 416,
					total: 3014,
				});
				expect(lines.reduce((sum, line) => sum + line.tax_amount, 0)).toBe(416);
			});

			test("a tax amount of exactly half a minor unit rounds up", async () => {
				const product = await seedProduct(10);
				const price = await seedPrice(product.id, 1005);
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
				});

				const [invoice] = await invoicesOf(subscription.id);

				expect(invoice).toMatchObject({
					subtotal: 1005,
					tax: 101,
					total: 1106,
				});
			});

			test("an upgrade and the reverse downgrade at the same instant net to zero", async () => {
				const product = await seedProduct();
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 11_001);
				const subscription = await subscribe({
					items: [{ price_id: basic.id, quantity: 1 }],
				});
				const start = new Date(Date.now() - 15 * DAY_MS);
				const end = new Date(start.getTime() + 30 * DAY_MS);
				await setPeriod(subscription.id, start, end, SubscriptionStatus.ACTIVE);
				const halfway = fixedClock(
					"proration-rounding",
					new Date(start.getTime() + 15 * DAY_MS),
				);

				await runWithClock(halfway, async () => {
					await kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: pro.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					});
					const { rows: upgraded } = await kit.pool.query<{
						pending_proration_adjustment: number;
					}>(
						"select pending_proration_adjustment::int as pending_proration_adjustment from subscriptions where id = $1",
						[stripPrefix(subscription.id)],
					);
					expect(upgraded[0]?.pending_proration_adjustment).toBe(501);
					await kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: basic.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					});
				});

				const { rows } = await kit.pool.query<{
					pending_proration_adjustment: number;
				}>(
					"select pending_proration_adjustment::int as pending_proration_adjustment from subscriptions where id = $1",
					[stripPrefix(subscription.id)],
				);
				expect(rows[0]?.pending_proration_adjustment).toBe(0);
			});
		});

		describe("package pricing", () => {
			test.each([
				[Model.PACKAGE, 25, undefined, 3, 3000],
				[Model.PACKAGE, 14, "NEAREST", 1, 1000],
				[Model.PACKAGE, 15, "NEAREST", 2, 2000],
				[Model.PER_UNIT, 14, "NEAREST", 1, 1000],
			] as const)(
				"%s with %i units in groups of 10 bills the same package count on the first and renewal invoices",
				async (model, quantity, round, packages, total) => {
					const product = await seedProduct();
					const price = await kit.internalAdapter.createPrice(
						priceCreateSchema.parse({
							product_id: product.id,
							unit_amount: 1000,
							currency: Currency.KES,
							type: Price.RECURRING,
							pricing_model: Model.PACKAGE,
							transform_quantity: { divide_by: 10, round },
							billing_interval: "MONTH",
							billing_interval_count: 1,
						}),
					);
					if (model === Model.PER_UNIT) {
						await kit.pool.query(
							"update prices set model = 'PER_UNIT', usage_aggregation = 'SUM' where id = $1",
							[stripPrefix(price.id)],
						);
					}
					const subscription = await subscribe({
						items: [{ price_id: price.id, quantity }],
					});

					const [first] = await invoicesOf(subscription.id);
					const renewal = await renew(subscription.id);

					for (const invoice of [first!, renewal]) {
						expect(invoice).toMatchObject({ subtotal: total, total });
						const { rows } = await kit.pool.query(
							"select quantity::int, currency from invoice_line_items where invoice_id = $1",
							[invoice.id],
						);
						expect(rows).toEqual([{ quantity: packages, currency: "KES" }]);
					}
				},
			);
		});

		describe("proration", () => {
			test("upgrade proration respects the subscription's percentage discount", async () => {
				const product = await seedProduct();
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 20_000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
				});
				const subscription = await subscribe({
					items: [{ price_id: basic.id, quantity: 1 }],
					discountId: discount.id,
				});
				const [first] = await invoicesOf(subscription.id);
				await midPeriod(subscription.id, 15);
				await kit.pool.query(
					"update invoices set period_start = $2 where id = $1",
					[first!.id, new Date(Date.now() - 15 * DAY_MS)],
				);

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const proration = (await invoicesOf(subscription.id)).at(-1)!;
				expect(first).toMatchObject({ total: 5000 });
				expect(proration).toMatchObject({ subtotal: 2500, total: 2500 });
			});

			test("immediate prorated cancel credits only what the discounted invoice charged", async () => {
				const product = await seedProduct();
				const price = await seedPrice(product.id, 10_000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
				});
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
					discountId: discount.id,
				});
				const [first] = await invoicesOf(subscription.id);
				await billedMidPeriod(subscription.id, first!.id, 18);

				const canceled = await kit.internalAdapter.cancelSubscription(
					subscription.id,
					{ cancel_at_period_end: false, prorate: true },
				);

				expect(canceled?.proration_credit?.amount).toBe(2000);
			});

			test("adding a metered item does not prorate unit_amount x quantity as a flat fee", async () => {
				const product = await seedProduct();
				const seat = await seedPrice(product.id, 10_000);
				const metered = await seedMeteredPrice(product.id, 5000);
				const subscription = await subscribe({
					items: [{ price_id: seat.id, quantity: 1 }],
				});
				await midPeriod(subscription.id, 15);

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [
						{ price_id: seat.id, quantity: 1 },
						{ price_id: metered.id, quantity: 1 },
					],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const prorations = (await invoicesOf(subscription.id)).filter(
					(invoice) => invoice.description === "Proration adjustment",
				);
				expect(prorations).toHaveLength(0);
			});

			test("immediate cancel with prorate credits only prepaid licensed fees", async () => {
				const product = await seedProduct();
				const seat = await seedPrice(product.id, 40_000);
				const metered = await seedMeteredPrice(product.id, 5000);
				const subscription = await subscribe({
					items: [
						{ price_id: seat.id, quantity: 1 },
						{ price_id: metered.id, quantity: 1 },
					],
				});
				const [first] = await invoicesOf(subscription.id);
				await billedMidPeriod(subscription.id, first!.id, 15);

				const canceled = await kit.internalAdapter.cancelSubscription(
					subscription.id,
					{ cancel_at_period_end: false, prorate: true },
				);

				expect(canceled?.proration_credit?.amount).toBe(20_000);
			});

			test("a downgrade after the discount was deleted credits the discounted amount that was billed", async () => {
				const product = await seedProduct();
				const pro = await seedPrice(product.id, 20_000);
				const basic = await seedPrice(product.id, 6000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
				});
				const subscription = await subscribe({
					items: [{ price_id: pro.id, quantity: 1 }],
					discountId: discount.id,
				});
				const [first] = await invoicesOf(subscription.id);
				await billedMidPeriod(subscription.id, first!.id, 15);
				await kit.internalAdapter.deleteDiscount(stripPrefix(discount.id));

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: basic.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				});

				expect(first).toMatchObject({ total: 10_000 });
				expect(await pendingProration(subscription.id)).toBe(-2000);
			});

			test("a period renewed after the discount was deleted prorates from the list price it was billed at", async () => {
				const product = await seedProduct();
				const pro = await seedPrice(product.id, 20_000);
				const basic = await seedPrice(product.id, 6000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
				});
				const subscription = await subscribe({
					items: [{ price_id: pro.id, quantity: 1 }],
					discountId: discount.id,
				});
				await kit.internalAdapter.deleteDiscount(stripPrefix(discount.id));
				const renewal = await renew(subscription.id);
				await billedMidPeriod(subscription.id, renewal.id, 15);

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: basic.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				});

				expect(renewal).toMatchObject({ discount: 0, total: 20_000 });
				expect(await pendingProration(subscription.id)).toBe(-7000);
			});

			test.for([
				{ change: "removes the discount", replacement: null, charged: 7500 },
				{ change: "swaps in a 25% discount", replacement: 25, charged: 5000 },
			])(
				"an upgrade that also $change prorates the new items with the discount it sets",
				async ({ replacement, charged }) => {
					const product = await seedProduct();
					const basic = await seedPrice(product.id, 10_000);
					const pro = await seedPrice(product.id, 20_000);
					const original = await seedDiscount({
						type: Discount.PERCENTAGE,
						value: 50,
						duration: DiscountDuration.FOREVER,
					});
					const next =
						replacement === null
							? null
							: await seedDiscount({
									type: Discount.PERCENTAGE,
									value: replacement,
									duration: DiscountDuration.FOREVER,
								});
					const subscription = await subscribe({
						items: [{ price_id: basic.id, quantity: 1 }],
						discountId: original.id,
					});
					const [first] = await invoicesOf(subscription.id);
					await billedMidPeriod(subscription.id, first!.id, 15);

					await kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: pro.id, quantity: 1 }],
						discount_id: next ? stripPrefix(next.id) : null,
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					});

					expect(first).toMatchObject({ total: 5000 });
					expect(await pendingProration(subscription.id)).toBe(charged);
				},
			);
		});

		describe("discounts", () => {
			test("FOREVER discount is applied on the renewal invoice", async () => {
				const product = await seedProduct();
				const price = await seedPrice(product.id, 10_000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
				});
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
					discountId: discount.id,
				});

				const first = await renew(subscription.id);
				const second = await renew(subscription.id);

				expect(first).toMatchObject({ discount: 5000, total: 5000 });
				expect(second).toMatchObject({ discount: 5000, total: 5000 });
				expect(await linesOf(second.id)).toEqual([
					{ amount: 10_000, discount_amount: 5000, tax_amount: 0 },
				]);
			});

			test.for([
				"2026-10-31",
				"2027-01-31",
				"2027-02-28",
				"2028-01-30",
				"2028-02-29",
				"2026-08-31",
				"2026-10-15",
			])(
				"REPEATING discount covers only its months and ONCE only the first invoice when subscribed on %s",
				async (day, { onTestFinished }) => {
					vi.useFakeTimers({
						toFake: ["Date"],
						now: new Date(`${day}T09:00:00.000Z`),
						shouldAdvanceTime: true,
					});
					onTestFinished(() => {
						vi.useRealTimers();
					});
					const product = await seedProduct();
					const price = await seedPrice(product.id, 10_000);
					const repeating = await seedDiscount({
						type: Discount.FIXED_AMOUNT,
						value: 1000,
						duration: DiscountDuration.REPEATING,
						durationInMonths: 2,
					});
					const once = await seedDiscount({
						type: Discount.FIXED_AMOUNT,
						value: 1000,
						duration: DiscountDuration.ONCE,
					});
					const repeated = await subscribe({
						items: [{ price_id: price.id, quantity: 1 }],
						discountId: repeating.id,
					});
					const single = await subscribe({
						items: [{ price_id: price.id, quantity: 1 }],
						discountId: once.id,
					});

					const repeatedDiscounts = [
						(await invoicesOf(repeated.id))[0]!.discount,
						(await renew(repeated.id)).discount,
						(await renew(repeated.id)).discount,
					];
					const singleDiscounts = [
						(await invoicesOf(single.id))[0]!.discount,
						(await renew(single.id)).discount,
					];

					expect(repeatedDiscounts).toEqual([1000, 1000, 0]);
					expect(singleDiscounts).toEqual([1000, 0]);
					expect(await redemptionsOf(repeated.id)).toBe(1);
				},
			);

			test("trial subscription receives its discount on the first paid invoice", async () => {
				const product = await seedProduct();
				const price = await seedPrice(product.id, 10_000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.ONCE,
				});
				const subscription = await subscribe({
					items: [{ price_id: price.id, quantity: 1 }],
					discountId: discount.id,
					trialDays: 7,
				});
				const redemptionsAtCreation = await redemptionsOf(subscription.id);

				const invoice = await endTrial(subscription.id);

				expect({
					redemptionsAtCreation,
					redemptions: await redemptionsOf(subscription.id),
					discount: invoice.discount,
					total: invoice.total,
				}).toEqual({
					redemptionsAtCreation: 0,
					redemptions: 1,
					discount: 5000,
					total: 5000,
				});
			});

			test("line items sum to the invoice header", async () => {
				const product = await seedProduct(30);
				const prices = await Promise.all(
					[0, 1, 2].map(() => seedPrice(product.id, 1000)),
				);
				const discount = await seedDiscount({
					type: Discount.FIXED_AMOUNT,
					value: 101,
					duration: DiscountDuration.ONCE,
				});
				const subscription = await subscribe({
					items: prices.map((price) => ({ price_id: price.id, quantity: 1 })),
					discountId: discount.id,
				});

				const [invoice] = await invoicesOf(subscription.id);
				const lines = await linesOf(invoice!.id);
				const sum = (key: keyof LineRow) =>
					lines.reduce((total, line) => total + line[key], 0);

				expect({
					discount: sum("discount_amount"),
					tax: sum("tax_amount"),
				}).toEqual({ discount: invoice!.discount, tax: invoice!.tax });
				expect(invoice).toMatchObject({
					subtotal: 3000,
					discount: 101,
					tax: 870,
					total: 3769,
				});
			});

			test("a percentage discount reaches only the eligible line, on the first invoice and on renewal", async () => {
				const eligibleProduct = await seedProduct();
				const otherProduct = await seedProduct();
				const eligiblePrice = await seedPrice(eligibleProduct.id, 10_000);
				const otherPrice = await seedPrice(otherProduct.id, 6000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
					productIds: [eligibleProduct.id],
				});
				const subscription = await subscribe({
					items: [
						{ price_id: eligiblePrice.id, quantity: 1 },
						{ price_id: otherPrice.id, quantity: 1 },
					],
					discountId: discount.id,
				});

				const [first] = await invoicesOf(subscription.id);
				const renewal = await renew(subscription.id);

				for (const invoice of [first!, renewal]) {
					expect(invoice).toMatchObject({
						subtotal: 16_000,
						discount: 5000,
						total: 11_000,
					});
					expect(await linesOf(invoice.id)).toEqual([
						{ amount: 10_000, discount_amount: 5000, tax_amount: 0 },
						{ amount: 6000, discount_amount: 0, tax_amount: 0 },
					]);
				}
			});

			test("an upgrade priced with a newly attached ONCE discount redeems it, so the renewal pays list price", async () => {
				const product = await seedProduct();
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 20_000);
				const once = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.ONCE,
				});
				const subscription = await subscribe({
					items: [{ price_id: basic.id, quantity: 1 }],
				});
				const [first] = await invoicesOf(subscription.id);
				await billedMidPeriod(subscription.id, first!.id, 15);
				await kit.internalAdapter.updateSubscription(subscription.id, {
					discount_id: stripPrefix(once.id),
				});

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				});
				const redemptionsAfterUpgrade = await redemptionsOf(subscription.id);
				const renewal = await renew(subscription.id);

				expect({
					pending: await pendingProration(subscription.id),
					redemptionsAfterUpgrade,
					renewalDiscount: renewal.discount,
					redemptions: await redemptionsOf(subscription.id),
				}).toEqual({
					pending: 0,
					redemptionsAfterUpgrade: 1,
					renewalDiscount: 0,
					redemptions: 1,
				});
			});

			test("a max_uses=1 discount used by one subscription's upgrade does not price another's", async () => {
				const product = await seedProduct();
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 20_000);
				const discount = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.FOREVER,
				});
				await kit.pool.query(
					"update discounts set max_uses = 1 where id = $1",
					[stripPrefix(discount.id)],
				);
				const upgrade = async () => {
					const subscription = await subscribe({
						items: [{ price_id: basic.id, quantity: 1 }],
					});
					const [first] = await invoicesOf(subscription.id);
					await billedMidPeriod(subscription.id, first!.id, 15);
					await kit.internalAdapter.updateSubscription(subscription.id, {
						discount_id: stripPrefix(discount.id),
					});
					await kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: pro.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
					});
					return pendingProration(subscription.id);
				};

				const firstPending = await upgrade();
				const secondPending = await upgrade();

				expect({ firstPending, secondPending }).toEqual({
					firstPending: 0,
					secondPending: 5000,
				});
			});

			test("voiding the proration invoice that first applied a max_uses=1 ONCE discount frees it for another subscription", async () => {
				const product = await seedProduct();
				const basic = await seedPrice(product.id, 10_000);
				const pro = await seedPrice(product.id, 30_000);
				const once = await seedDiscount({
					type: Discount.PERCENTAGE,
					value: 50,
					duration: DiscountDuration.ONCE,
				});
				await kit.pool.query(
					"update discounts set max_uses = 1 where id = $1",
					[stripPrefix(once.id)],
				);
				const discountRedemptions = async () => {
					const { rows } = await kit.pool.query<{ count: string }>(
						"select count(*) from discount_redemptions where discount_id = $1",
						[stripPrefix(once.id)],
					);
					return Number(rows[0]?.count ?? 0);
				};
				const upgrade = async () => {
					const subscription = await subscribe({
						items: [{ price_id: basic.id, quantity: 1 }],
					});
					const [first] = await invoicesOf(subscription.id);
					await billedMidPeriod(subscription.id, first!.id, 15);
					await kit.internalAdapter.updateSubscription(subscription.id, {
						discount_id: stripPrefix(once.id),
					});
					await kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: pro.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					});
					return (await invoicesOf(subscription.id)).at(-1)!;
				};

				const firstProration = await upgrade();
				const redemptionsAfterUpgrade = await discountRedemptions();
				await kit.internalAdapter.voidInvoice(firstProration.id);
				const redemptionsAfterVoid = await discountRedemptions();
				const secondProration = await upgrade();

				expect({
					first: firstProration.total,
					redemptionsAfterUpgrade,
					redemptionsAfterVoid,
					second: secondProration.total,
					redemptions: await discountRedemptions(),
				}).toEqual({
					first: 2500,
					redemptionsAfterUpgrade: 1,
					redemptionsAfterVoid: 0,
					second: 2500,
					redemptions: 1,
				});
			});
		});
	},
);
