import {
	CollectionMethod,
	Currency,
	Discount,
	DiscountDuration,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { enqueueSubscriptionRenewal } from "@/core/queue/queues/jobs";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import { TEST_CLOCK_CUSTOMER_LIMIT } from "@/core/test-clocks/limits";
import type { TestClockResponse } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import { createTestClockApp } from "@/test-support/test-clock-harness";
import {
	type TestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const { provider, settleConfiguredPrompt } = await createSettlementFixture();
const skip = testClockUnavailable();
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"subscription lifecycle under stress (real PostgreSQL + Redis + test clocks)",
	() => {
		let app: TestClockApp;
		let queues: InternalQueues;

		beforeAll(async () => {
			app = await createTestClockApp({
				providers: { daraja: provider },
				baseURL: "https://merchant.example",
			});
			const appQueues = await app.senly.$queues;
			if (!appQueues) throw new Error("the app exposes no queues");
			queues = appQueues;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		afterEach(() => {
			expect(app.safaricomCalls()).toEqual([]);
		});

		const clockTime = (clock: TestClockResponse) =>
			new Date(clock.frozen_time * 1000);

		const onClock = <T>(clock: TestClockResponse, fn: () => Promise<T>) =>
			runWithClock(fixedClock(clock.id, clockTime(clock)), fn);

		const advance = async (
			clock: TestClockResponse,
			to: Date,
			timeoutMs = 60_000,
		) => {
			const ready = await app.senly.testClocks.advanceAndWait(clock.id, {
				to: Math.floor(to.getTime() / 1000),
				timeoutMs,
			});
			expect(ready.status).toBe("READY");
			return ready;
		};

		const subscriptionQueueIdle = () =>
			app.waitFor(
				async () => {
					const counts = await queues.subscription.getJobCounts(
						"waiting",
						"active",
						"prioritized",
					);
					return (
						(counts.waiting ?? 0) +
						(counts.active ?? 0) +
						(counts.prioritized ?? 0)
					);
				},
				(pending) => pending === 0,
				120_000,
			);

		let seq = 0;
		const seedCustomer = async (testClockId?: string) => {
			seq += 1;
			const customer = await app.context.internalAdapter.createCustomer({
				email: `stress-${seq}-${Date.now()}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				test_clock_id: testClockId,
			});
			const method = await app.context.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: {
					type: "phone",
					value: customer.phone_number ?? "+254700000000",
				},
				provider: "daraja",
			});
			return { customer, method };
		};

		const seedPrice = async (unitAmount: number, tax = 0) => {
			seq += 1;
			const product = await app.context.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Stress plan ${seq}-${Date.now()}`,
					type: Product.SERVICE,
					tax: tax > 0 ? tax : undefined,
				}),
			);
			return app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const pay = async (invoiceId: string) => {
			const invoice =
				await app.context.internalAdapter.findInvoiceById(invoiceId);
			if (!invoice) throw new Error(`invoice ${invoiceId} not found`);
			await app.database.pool.query(
				"update payment_intents set status = 'CANCELED', canceled_at = now() where invoice_id = $1 and status in ('REQUIRES_CONFIRMATION', 'REQUIRES_ACTION')",
				[stripPrefix(invoice.id)],
			);
			const intent = await app.context.internalAdapter.createPaymentIntent({
				amount: invoice.amount_due,
				currency: Currency.KES,
				phone_number: invoice.customer_phone ?? "+254700000000",
				customer_id: invoice.customer_id,
				provider: "daraja",
				invoice_id: invoice.id,
				subscription_id: invoice.subscription_id ?? undefined,
			});
			const intentId = stripPrefix(intent.id);
			await app.database.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[intentId, PaymentIntentStatus.PROCESSING],
			);
			await app.database.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[stripPrefix(invoice.id), intentId],
			);
			await settleConfiguredPrompt(app.context, {
				provider: "daraja",
				provider_account_id: "600000",
				payment_intent_id: intentId,
				provider_transaction_id: `ws_CO_${intentId}`,
				provider_event_id: `EVT_${intentId}`,
				provider_event_payload_hash: `hash_${intentId}`,
				result_code: 0,
				result_description: "Success",
				amount: invoice.amount_due,
			});
		};

		const subscriptionRow = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{
				status: string;
				current_period_end: Date;
			}>("select status, current_period_end from subscriptions where id = $1", [
				stripPrefix(subscriptionId),
			]);
			return rows[0];
		};

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{
				id: string;
				status: string;
				total: number;
				amount_due: number;
			}>(
				"select id, status, total::int, amount_due::int from invoices where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		test("paying the first invoice activates a subscription due on receipt", async () => {
			const { customer, method } = await seedCustomer();
			const price = await seedPrice(25_000);
			const subscription = await app.context.internalAdapter.createSubscription(
				{
					customer_id: stripPrefix(customer.id),
					payment_method_id: stripPrefix(method.id),
					items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					cancel_at_period_end: false,
				},
			);
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);
			const [draft] = await invoicesOf(subscription.id);
			await app.context.internalAdapter.finalizeInvoice(draft!.id);
			const [first] = await invoicesOf(subscription.id);

			await pay(first!.id);

			expect((await invoicesOf(subscription.id))[0]?.status).toBe(
				InvoiceStatus.PAID,
			);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const due =
				await app.context.internalAdapter.findSubscriptionsDueForRenewal(
					new Date(Date.now() + 40 * DAY_MS),
				);
			expect(due.map((row) => row.id)).toContain(subscription.id);
			expect(await app.ledgerViolations()).toEqual([]);
		});

		test("a subscription due on receipt starts ACTIVE when the first invoice is free", async () => {
			const { customer, method } = await seedCustomer();
			const price = await seedPrice(25_000);
			const discount = await app.context.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `FREE${Date.now()}`,
					type: Discount.PERCENTAGE,
					percent_off: 100,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					duration: DiscountDuration.ONCE,
					applies_to_all_products: true,
					applies_to_all_prices: true,
				}),
			);
			const subscription = await app.context.internalAdapter.createSubscription(
				{
					customer_id: stripPrefix(customer.id),
					payment_method_id: stripPrefix(method.id),
					items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					cancel_at_period_end: false,
					discount_id: stripPrefix(discount.id),
				},
			);

			const [first] = await invoicesOf(subscription.id);
			expect(first?.total).toBe(0);
			expect(subscription.status).toBe(SubscriptionStatus.ACTIVE);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
		});

		test("concurrent item replacements leave exactly one item set", async () => {
			const { customer } = await seedCustomer();
			const prices = await Promise.all(
				Array.from({ length: 20 }, (_, index) =>
					seedPrice(1_000 * (index + 1)),
				),
			);
			const subscription = await app.context.internalAdapter.createSubscription(
				{
					customer_id: stripPrefix(customer.id),
					items: [{ price_id: stripPrefix(prices[0]!.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				},
			);

			await Promise.allSettled(
				prices.map((price) =>
					app.context.internalAdapter.updateSubscription(
						stripPrefix(subscription.id),
						{
							items: [{ price_id: stripPrefix(price.id), quantity: 2 }],
							proration_behavior: ProrationBehavior.NONE,
						},
					),
				),
			);

			const { rows } = await app.database.pool.query<{ count: string }>(
				"select count(*) from subscription_items where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(Number(rows[0]?.count)).toBe(1);
		});

		test("concurrent quantity changes prorate only the net change", async () => {
			const clock = await app.clock(
				"concurrent quantity changes",
				new Date("2026-03-16T00:00:00.000Z"),
			);
			const { customer } = await seedCustomer(clock.id);
			const price = await seedPrice(10_000);
			const subscription = await onClock(clock, () =>
				app.context.internalAdapter.createSubscription({
					customer_id: stripPrefix(customer.id),
					items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				}),
			);
			await app.database.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date("2026-03-01T00:00:00.000Z"),
					new Date("2026-03-31T00:00:00.000Z"),
				],
			);
			const itemId = stripPrefix(subscription.items[0]!.id);

			const results = await onClock(clock, () =>
				Promise.allSettled(
					Array.from({ length: 20 }, (_, index) =>
						app.context.internalAdapter.updateSubscriptionItem(itemId, {
							quantity: index + 2,
							proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
						}),
					),
				),
			);

			expect(results.every((result) => result.status === "fulfilled")).toBe(
				true,
			);
			const { rows } = await app.database.pool.query<{
				quantity: number;
				pending_proration_adjustment: number;
			}>(
				`select i.quantity, s.pending_proration_adjustment::int as pending_proration_adjustment
				   from subscription_items i join subscriptions s on s.id = i.subscription_id
				  where s.id = $1`,
				[stripPrefix(subscription.id)],
			);
			expect(rows).toHaveLength(1);
			expect(rows[0]!.pending_proration_adjustment).toBe(
				(rows[0]!.quantity - 1) * 5_000,
			);
		});

		const switchFromTaxedPlan = async (
			toAmount: number,
			behavior: ProrationBehavior,
		) => {
			const clock = await app.clock(
				"taxed plan switch",
				new Date("2026-03-16T00:00:00.000Z"),
			);
			const { customer } = await seedCustomer(clock.id);
			const taxed = await seedPrice(10_000, 16);
			const untaxed = await seedPrice(toAmount);
			const subscription = await onClock(clock, () =>
				app.context.internalAdapter.createSubscription({
					customer_id: stripPrefix(customer.id),
					items: [{ price_id: stripPrefix(taxed.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				}),
			);
			const subscriptionId = stripPrefix(subscription.id);
			await app.database.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[
					subscriptionId,
					new Date("2026-03-01T00:00:00.000Z"),
					new Date("2026-03-31T00:00:00.000Z"),
				],
			);
			await app.database.pool.query(
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, period_start = $2, created_at = $2 where subscription_id = $1",
				[subscriptionId, new Date("2026-03-01T00:00:00.000Z")],
			);
			await onClock(clock, () =>
				app.context.internalAdapter.updateSubscription(subscriptionId, {
					items: [{ price_id: stripPrefix(untaxed.id), quantity: 1 }],
					proration_behavior: behavior,
				}),
			);
			return { clock, subscriptionId };
		};

		const invoiceTotals = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{
				description: string | null;
				subtotal: number;
				tax: number;
				total: number;
				line_tax: number;
			}>(
				`select i.description, i.subtotal::int, i.tax::int, i.total::int,
				        (select coalesce(sum(tax_amount), 0)::int from invoice_line_items l where l.invoice_id = i.id) as line_tax
				   from invoices i where i.subscription_id = $1 order by i.created_at, i.number`,
				[subscriptionId],
			);
			return rows;
		};

		test("an invoiced upgrade from a taxed plan to an untaxed plan bills the net difference", async () => {
			const { subscriptionId } = await switchFromTaxedPlan(
				20_000,
				ProrationBehavior.ALWAYS_INVOICE,
			);

			const proration = (await invoiceTotals(subscriptionId)).at(-1);
			expect(proration?.description).toBe("Proration adjustment");
			expect(proration?.total).toBe(10_000 - 5_000 - 800);
			expect(proration?.tax).toBeGreaterThanOrEqual(0);
			expect(proration?.tax).toBe(proration?.line_tax);
		});

		test("a deferred downgrade credit from a taxed plan renews onto an untaxed plan", async () => {
			const { clock, subscriptionId } = await switchFromTaxedPlan(
				2_000,
				ProrationBehavior.CREATE_PRORATIONS,
			);

			await advance(clock, new Date("2026-03-31T00:01:00.000Z"));

			const renewal = (await invoiceTotals(subscriptionId)).at(-1);
			const { rows } = await app.database.pool.query<{ gross: number }>(
				"select (pending_proration_adjustment + pending_proration_tax)::int as gross from subscriptions where id = $1",
				[subscriptionId],
			);
			expect(renewal?.total).toBe(0);
			expect(renewal?.tax).toBeGreaterThanOrEqual(0);
			expect(renewal?.tax).toBe(renewal?.line_tax);
			expect(rows[0]?.gross).toBe(-(5_000 + 800 - 1_000) + 2_000);
		});

		// A sweep enqueues at most 100; more would only queue behind the subscription worker's 20 jobs/s limiter.
		const redeliverRenewals = (
			ids: string[],
			periodEnd: Date,
			delivery: string,
		) =>
			Promise.all(
				ids.map((id) =>
					enqueueSubscriptionRenewal(
						queues,
						{ subscription_id: id, period_end: periodEnd.toISOString() },
						{ jobId: `stress-${delivery}-${id}` },
					),
				),
			);

		test("1,000 subscriptions due at once renew exactly once under concurrent workers and duplicate sweeps", async () => {
			const clocks: TestClockResponse[] = [await app.clock("1,000 renewals 1")];
			for (
				let index = 2;
				index <= 1_000 / TEST_CLOCK_CUSTOMER_LIMIT;
				index += 1
			) {
				clocks.push(
					await app.clock(`1,000 renewals ${index}`, clockTime(clocks[0]!)),
				);
			}
			const price = await seedPrice(12_345, 16);
			const ids: string[] = [];
			for (const clock of clocks) {
				for (let batch = 0; batch < 2; batch += 1) {
					const created = await Promise.all(
						Array.from({ length: TEST_CLOCK_CUSTOMER_LIMIT / 2 }, async () => {
							const { customer } = await seedCustomer(clock.id);
							const subscription = await onClock(clock, () =>
								app.context.internalAdapter.createSubscription({
									customer_id: stripPrefix(customer.id),
									items: [{ price_id: stripPrefix(price.id), quantity: 2 }],
									collection_method: CollectionMethod.SEND_INVOICE,
									days_until_due: 7,
									cancel_at_period_end: false,
								}),
							);
							return stripPrefix(subscription.id);
						}),
					);
					ids.push(...created);
				}
			}
			expect(ids).toHaveLength(1_000);
			await app.database.pool.query(
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0 where subscription_id = any($1::uuid[])",
				[ids],
			);
			const clockIds = clocks.map((clock) => stripPrefix(clock.id));
			const { rows: periods } = await app.database.pool.query<{
				current_period_end: Date;
			}>(
				"select distinct current_period_end from subscriptions where test_clock_id = any($1::uuid[])",
				[clockIds],
			);
			expect(periods).toHaveLength(1);
			const periodEnd = periods[0]!.current_period_end;

			await Promise.all(
				clocks.map((clock) =>
					advance(clock, new Date(periodEnd.getTime() - 1000)),
				),
			);
			const swept = ids.slice(0, 100);
			await Promise.all([
				...clocks.map((clock) =>
					advance(clock, new Date(periodEnd.getTime() + 1000), 200_000),
				),
				redeliverRenewals(swept, periodEnd, "sweep-a"),
				redeliverRenewals(swept, periodEnd, "sweep-b"),
			]);
			await redeliverRenewals(swept, periodEnd, "late");
			await subscriptionQueueIdle();

			const { rows } = await app.database.pool.query<{
				id: string;
				current_period_start: Date;
				invoices: number;
				renewal_total: number;
			}>(
				`select s.id, s.current_period_start,
				        (select count(*)::int from invoices i where i.subscription_id = s.id) as invoices,
				        (select coalesce(sum(i.total), 0)::int from invoices i
				          where i.subscription_id = s.id and i.period_start = s.current_period_start) as renewal_total
				   from subscriptions s where s.test_clock_id = any($1::uuid[])`,
				[clockIds],
			);
			expect(rows).toHaveLength(ids.length);
			expect(
				rows.filter(
					(row) =>
						row.invoices !== 2 ||
						row.current_period_start.getTime() !== periodEnd.getTime() ||
						row.renewal_total !== 24_690 + 3_950,
				),
			).toEqual([]);
			const { rows: due } = await app.database.pool.query<{ count: number }>(
				`select count(*)::int as count from subscriptions s
				   join test_clocks c on c.id = s.test_clock_id
				  where s.test_clock_id = any($1::uuid[]) and s.status = 'ACTIVE'
				    and s.current_period_end <= c.frozen_time`,
				[clockIds],
			);
			expect(due[0]?.count).toBe(0);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 300_000);

		test("a subscription recovered after its period ended is renewed without waiting out the retained job", async () => {
			const clock = await app.clock("recovered after period end");
			const now = clockTime(clock).getTime();
			const { customer, method } = await seedCustomer(clock.id);
			const price = await seedPrice(30_000);
			const subscription = await onClock(clock, () =>
				app.context.internalAdapter.createSubscription({
					customer_id: stripPrefix(customer.id),
					payment_method_id: stripPrefix(method.id),
					items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					cancel_at_period_end: false,
				}),
			);
			const subscriptionId = stripPrefix(subscription.id);
			const [draft] = await invoicesOf(subscription.id);
			await onClock(clock, () =>
				app.context.internalAdapter.finalizeInvoice(draft!.id),
			);
			const periodStart = new Date(now - 32 * DAY_MS);
			const periodEnd = new Date(now - 2 * DAY_MS);
			await app.database.pool.query(
				`update subscriptions set status = 'PAST_DUE', current_period_start = $2,
				        current_period_end = $3, billing_cycle_anchor = $2 where id = $1`,
				[subscriptionId, periodStart, periodEnd],
			);
			await app.database.pool.query(
				"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
				[subscriptionId, periodStart, periodEnd],
			);
			const [open] = await invoicesOf(subscription.id);

			await enqueueSubscriptionRenewal(queues, {
				subscription_id: subscription.id,
				period_end: periodEnd.toISOString(),
			});
			await subscriptionQueueIdle();

			const issued = await app.waitFor(
				() => invoicesOf(subscription.id),
				(rows) => rows.length === 2 && rows[1]!.status === InvoiceStatus.OPEN,
			);
			const payOnClock = async (invoiceId: string) => {
				const result = await app.request(
					"POST",
					`/invoices/${addPrefix("invoices", invoiceId)}/pay`,
					{ payment_method_id: method.id },
				);
				expect(result.status, JSON.stringify(result.json)).toBe(200);
				await app.waitFor(
					() => app.context.internalAdapter.findInvoiceById(invoiceId),
					(invoice) => invoice?.status === InvoiceStatus.PAID,
				);
			};
			await payOnClock(issued[1]!.id);
			const renewed = await invoicesOf(subscription.id);
			expect(renewed.map((invoice) => invoice.status)).toEqual([
				InvoiceStatus.OPEN,
				InvoiceStatus.PAID,
			]);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			await payOnClock(open!.id);
			expect((await subscriptionRow(subscription.id))?.status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const advanced = await advance(clock, new Date(now + 1000));

			expect(
				(await subscriptionRow(subscription.id))?.current_period_end.getTime(),
			).toBeGreaterThan(clockTime(advanced).getTime());
			expect(await invoicesOf(subscription.id)).toHaveLength(2);
			expect(await app.ledgerViolations()).toEqual([]);
		});
	},
);
