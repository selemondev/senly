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

const DAY_MS = 86_400_000;

describe.skipIf(skip !== null)(
	"real-time sweeps skip clocked rows (real PostgreSQL)",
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

		const seedPrice = async () => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Sweep plan ${++seq}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 50_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedCustomers = async () => {
			const clock = await kit.internalAdapter.createTestClock({
				name: "sweeps",
				frozen_time: new Date("2030-01-01Z"),
			});
			const customer = (testClockId?: string) =>
				kit.internalAdapter.createCustomer({
					email: `sweep-${++seq}@example.com`,
					first_name: "Wanjiru",
					phone_number: `+2547${String(seq).padStart(8, "0")}`,
					test_clock_id: testClockId,
				});
			return {
				clock,
				real: await customer(),
				clocked: await customer(clock.id),
			};
		};

		const seedSubscriptions = async () => {
			const { real, clocked } = await seedCustomers();
			const price = await seedPrice();
			const subscribe = (customerId: string) =>
				kit.internalAdapter.createSubscription({
					customer_id: customerId,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
			return {
				real: await subscribe(real.id),
				clocked: await subscribe(clocked.id),
			};
		};

		const seedInvoices = async () => {
			const { real, clocked } = await seedCustomers();
			const invoice = (customerId: string) =>
				kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customerId,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
			return {
				real: await invoice(real.id),
				clocked: await invoice(clocked.id),
			};
		};

		const seedPaymentIntents = async () => {
			const { real, clocked } = await seedCustomers();
			const intent = (customerId: string) =>
				kit.internalAdapter.createPaymentIntent({
					amount: 1_000,
					currency: Currency.KES,
					phone_number: "+254700000001",
					customer_id: customerId,
					provider: "DARAJA",
				});
			return {
				real: await intent(real.id),
				clocked: await intent(clocked.id),
			};
		};

		const set = (table: string, ids: string[], assignments: string) =>
			kit.pool.query(`update ${table} set ${assignments} where id = any($1)`, [
				ids.map(stripPrefix),
			]);

		const expectOnlyReal = (
			found: { id: string }[],
			pair: { real: { id: string }; clocked: { id: string } },
		) => {
			const ids = found.map((row) => row.id);
			expect(ids).toContain(pair.real.id);
			expect(ids).not.toContain(pair.clocked.id);
		};

		it("renewals", async () => {
			const pair = await seedSubscriptions();
			await set(
				"subscriptions",
				[pair.real.id, pair.clocked.id],
				"status = 'ACTIVE', current_period_start = now() - interval '31 days', current_period_end = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findSubscriptionsDueForRenewal(new Date()),
				pair,
			);
		});

		it("trial ends", async () => {
			const pair = await seedSubscriptions();
			await set(
				"subscriptions",
				[pair.real.id, pair.clocked.id],
				"status = 'TRIALING', trial_end = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findSubscriptionsWithExpiringTrials(
					new Date(),
				),
				pair,
			);
		});

		it("resumes", async () => {
			const pair = await seedSubscriptions();
			await set(
				"subscriptions",
				[pair.real.id, pair.clocked.id],
				"status = 'PAUSED', resumes_at = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findPausedSubscriptionsToResume(new Date()),
				pair,
			);
		});

		it("subscription dunning", async () => {
			const pair = await seedSubscriptions();
			await set(
				"subscriptions",
				[pair.real.id, pair.clocked.id],
				"status = 'PAST_DUE'",
			);
			await kit.pool.query(
				"update invoices set status = 'OPEN', collection_method = 'SEND_INVOICE', due_date = null, amount_due = 100 where subscription_id = any($1)",
				[[pair.real.id, pair.clocked.id].map(stripPrefix)],
			);
			const due = await kit.internalAdapter.findSubscriptionsDueForDunning(100);
			expectOnlyReal(
				due.map((candidate) => ({ id: candidate.subscription_id })),
				pair,
			);
		});

		it("auto-finalize", async () => {
			const pair = await seedInvoices();
			await set(
				"invoices",
				[pair.real.id, pair.clocked.id],
				"status = 'DRAFT', auto_advance = true, period_end = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findInvoicesDueForAutoFinalize(new Date()),
				pair,
			);
		});

		it("invoice dunning", async () => {
			const pair = await seedInvoices();
			await set(
				"invoices",
				[pair.real.id, pair.clocked.id],
				"status = 'OPEN', attempt_count = 0, due_date = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findInvoicesForDunning(new Date(), 100),
				pair,
			);
		});

		it("checkout expiry", async () => {
			const { real, clocked } = await seedCustomers();
			const price = await seedPrice();
			const session = (customer: { id: string; email: string }) =>
				kit.internalAdapter.createCheckoutSession({
					currency: "KES",
					mode: CheckoutSessionMode.PAYMENT,
					customer_id: stripPrefix(customer.id),
					customer_email: customer.email,
					success_url: "/billing/success",
					cancel_url: "/billing/cancel",
					line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				});
			const pair = {
				real: await session(real),
				clocked: await session(clocked),
			};
			await set(
				"checkout_sessions",
				[pair.real.id, pair.clocked.id],
				"expires_at = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findExpiredCheckoutSessions(new Date(), 100),
				pair,
			);
		});

		it("stale payment intents", async () => {
			const pair = await seedPaymentIntents();
			await set(
				"payment_intents",
				[pair.real.id, pair.clocked.id],
				"status = 'PROCESSING'",
			);
			for (const intent of [pair.real, pair.clocked]) {
				await kit.internalAdapter.updatePaymentIntent(intent.id, {
					provider_transaction_id: `ws_CO_${stripPrefix(intent.id)}`,
				});
			}
			await set(
				"payment_intents",
				[pair.real.id, pair.clocked.id],
				"updated_at = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findStalePaymentIntents(new Date(), 100),
				pair,
			);
		});

		it("stale refunds", async () => {
			const intents = await seedPaymentIntents();
			const refund = (intent: { id: string; customer_id: string }) =>
				kit.internalAdapter.createRefund({
					payment_intent_id: intent.id,
					customer_id: intent.customer_id,
					amount: 500,
					currency: Currency.KES,
					provider: "DARAJA",
				});
			const pair = {
				real: await refund(intents.real),
				clocked: await refund(intents.clocked),
			};
			await set(
				"refunds",
				[pair.real.id, pair.clocked.id],
				"status = 'PROCESSING', updated_at = now() - interval '1 day'",
			);
			expectOnlyReal(
				await kit.internalAdapter.findStaleProcessingRefunds(
					new Date(Date.now() - DAY_MS / 2),
					100,
				),
				pair,
			);
		});

		it("copies the customer's clock onto every child row it creates", async () => {
			const { clock, clocked } = await seedCustomers();
			const price = await seedPrice();
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: clocked.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: clocked.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254700000001",
				customer_id: clocked.id,
				provider: "DARAJA",
			});
			const session = await kit.internalAdapter.createCheckoutSession({
				currency: "KES",
				mode: CheckoutSessionMode.PAYMENT,
				customer_id: stripPrefix(clocked.id),
				customer_email: clocked.email,
				success_url: "/billing/success",
				cancel_url: "/billing/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
			});
			const refund = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: clocked.id,
				amount: 500,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			for (const row of [subscription, invoice, intent, session, refund]) {
				expect(row.test_clock_id).toBe(clock.id);
			}
			const { rows } = await kit.pool.query<{ test_clock_id: string }>(
				"select test_clock_id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			for (const row of rows) {
				expect(row.test_clock_id).toBe(stripPrefix(clock.id));
			}
		});
	},
);
