import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const DAY0 = new Date("2030-01-01T00:00:00Z");
const day = (n: number) => new Date(DAY0.getTime() + n * 86_400_000);

describe.skipIf(skip !== null)(
	"findNextTestClockEvent (real PostgreSQL)",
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

		const seedClockedCustomer = async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "due",
				frozen_time: DAY0,
			});
			const customer = await kit.internalAdapter.createCustomer({
				email: `due-${++seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				test_clock_id: clock.id,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Due plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 50_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			return { clock, customer, price };
		};

		const set = (table: string, id: string, assignments: string) =>
			kit.pool.query(`update ${table} set ${assignments} where id = $1`, [
				stripPrefix(id),
			]);

		it("includes the first invoice reminder exactly at the clock cutoff", async () => {
			const { clock, customer } = await seedClockedCustomer();
			await set("customers", customer.id, "time_zone = 'UTC'");
			const invoice = await kit.internalAdapter.createInvoice({
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await set(
				"invoices",
				invoice.id,
				"status = 'OPEN', due_date = '2030-01-08T12:00:00Z'",
			);
			const at = new Date("2030-01-05T12:00:00Z");
			expect(
				await kit.internalAdapter.findNextTestClockEvent(
					clock.id,
					new Date(at.getTime() - 1),
				),
			).toBeNull();
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, at),
			).toMatchObject({ type: "invoice_reminder", at, invoice_id: invoice.id });
		});

		it("returns due events in time order and nothing past notAfter", async () => {
			const { clock, customer, price } = await seedClockedCustomer();
			const subscribe = () =>
				kit.internalAdapter.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
			const renewing = await subscribe();
			const trialing = await subscribe();
			await kit.pool.query(
				"update invoices set status = 'VOID' where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
				[stripPrefix(renewing.id), DAY0, day(30)],
			);
			await kit.pool.query(
				"update subscriptions set status = 'TRIALING', trial_end = $2 where id = $1",
				[stripPrefix(trialing.id), day(10)],
			);
			const session = await kit.internalAdapter.createCheckoutSession({
				currency: "KES",
				mode: CheckoutSessionMode.PAYMENT,
				customer_id: stripPrefix(customer.id),
				customer_email: customer.email,
				success_url: "/billing/success",
				cancel_url: "/billing/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
			});
			await kit.pool.query(
				"update checkout_sessions set expires_at = $2 where id = $1",
				[stripPrefix(session.id), day(1)],
			);

			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(31)),
			).toEqual({
				type: "checkout_expiry",
				at: day(1),
				checkout_session_id: session.id,
			});

			await set("checkout_sessions", session.id, "status = 'EXPIRED'");
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(5)),
			).toBeNull();
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(31)),
			).toEqual({
				type: "reminder",
				at: day(7),
				subscription_id: trialing.id,
				kind: "trial",
				period_end: day(10).toISOString(),
			});
			await set(
				"subscriptions",
				trialing.id,
				"trial_reminder_sent_for = trial_end",
			);
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(31)),
			).toEqual({
				type: "trial_end",
				at: day(10),
				subscription_id: trialing.id,
			});

			await set("subscriptions", trialing.id, "status = 'CANCELED'");
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(31)),
			).toEqual({
				type: "renewal",
				at: day(30),
				subscription_id: renewing.id,
				period_end: day(30).toISOString(),
			});
		});

		it("ignores rows on other clocks and real time", async () => {
			const { clock } = await seedClockedCustomer();
			const other = await seedClockedCustomer();
			const realCustomer = await kit.internalAdapter.createCustomer({
				email: `due-real-${++seq}@example.com`,
				first_name: "Baraka",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			for (const customer of [other.customer, realCustomer]) {
				const session = await kit.internalAdapter.createCheckoutSession({
					currency: "KES",
					mode: CheckoutSessionMode.PAYMENT,
					customer_id: stripPrefix(customer.id),
					customer_email: customer.email,
					success_url: "/billing/success",
					cancel_url: "/billing/cancel",
					line_items: [{ price_id: stripPrefix(other.price.id), quantity: 1 }],
				});
				await kit.pool.query(
					"update checkout_sessions set expires_at = $2 where id = $1",
					[stripPrefix(session.id), day(1)],
				);
			}
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(31)),
			).toBeNull();
		});

		it("schedules a payment status check five minutes after a simulated push while the intent is open", async () => {
			const { clock, customer } = await seedClockedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254708000003",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await set("payment_intents", intent.id, "status = 'PROCESSING'");
			await kit.internalAdapter.updatePaymentIntent(intent.id, {
				provider_transaction_id: "ws_CO_due",
			});
			await kit.internalAdapter.recordSimulatedResult(
				clock.id,
				"ws_CO_due",
				"no_response",
				day(2),
			);
			const checkAt = new Date(day(2).getTime() + 5 * 60_000);

			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(2)),
			).toBeNull();
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, checkAt),
			).toEqual({
				type: "payment_status_check",
				at: checkAt,
				payment_intent_id: intent.id,
			});

			await set("payment_intents", intent.id, "status = 'FAILED'");
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(3)),
			).toBeNull();
		});

		it("orders events at the same time by type", async () => {
			const { clock, customer, price } = await seedClockedCustomer();
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await kit.pool.query(
				"update invoices set status = 'VOID' where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
				[stripPrefix(subscription.id), DAY0, day(1)],
			);
			const session = await kit.internalAdapter.createCheckoutSession({
				currency: "KES",
				mode: CheckoutSessionMode.PAYMENT,
				customer_id: stripPrefix(customer.id),
				customer_email: customer.email,
				success_url: "/billing/success",
				cancel_url: "/billing/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
			});
			await kit.pool.query(
				"update checkout_sessions set expires_at = $2 where id = $1",
				[stripPrefix(session.id), day(1)],
			);
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(2)),
			).toMatchObject({ type: "renewal", at: day(1) });

			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(2), [
					{ type: "renewal", id: subscription.id, at: day(1) },
				]),
			).toMatchObject({ type: "checkout_expiry", at: day(1) });
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(2), [
					{ type: "renewal", id: subscription.id, at: day(0) },
				]),
			).toMatchObject({ type: "renewal", at: day(1) });
		});

		it("expires a clocked incomplete subscription 23 hours after it starts", async () => {
			const { clock, customer, price } = await seedClockedCustomer();
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await kit.pool.query(
				"update invoices set status = 'VOID' where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			await kit.pool.query(
				"update subscriptions set status = 'INCOMPLETE', current_period_start = $2, current_period_end = $3 where id = $1",
				[stripPrefix(subscription.id), DAY0, day(30)],
			);
			const expiresAt = new Date(DAY0.getTime() + 23 * 3_600_000);

			expect(
				await kit.internalAdapter.findNextTestClockEvent(
					clock.id,
					new Date(expiresAt.getTime() - 1),
				),
			).toBeNull();
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(2)),
			).toEqual({
				type: "incomplete_expiry",
				at: expiresAt,
				subscription_id: subscription.id,
			});
			expect(
				await kit.internalAdapter.findNextTestClockEvent(clock.id, day(2), [
					{ type: "incomplete_expiry", id: subscription.id, at: expiresAt },
				]),
			).toBeNull();
		});
	},
);
