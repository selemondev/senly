import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { DarajaProviderError } from "@/core/providers/daraja/client";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	type CustomerResponse,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PRO = 150_000;
const JAN_1 = new Date("2030-01-01T00:00:00Z");
const JAN_15 = new Date("2030-01-15T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");
const FEB_15 = new Date("2030-02-15T00:00:00Z");
const BUSY_MESSAGE =
	"Unable to lock subscriber, a transaction is already in process for the current subscriber";

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_due: number;
	amount_paid: number;
	attempt_count: number;
	period_start: number;
	last_failure_code: string | null;
};
type Intent = {
	id: string;
	status: string;
	amount: number;
	phone_number: string;
	invoice_id: string;
};
type Clock = { outcome_queue: { kind: string; outcome: string }[] };

const unix = (at: Date) => Math.floor(at.getTime() / 1000);

describe.skipIf(skip !== null)(
	"a customer with several subscriptions (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let priceId: string;

		beforeAll(async () => {
			app = await createTestClockApp();
			const product = await app.context.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Pro",
					type: Product.SERVICE,
				}),
			);
			const price = await app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: PRO,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			priceId = price.id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const queueOutcomes = async (
			clockId: string,
			outcomes: TestClockOutcomeName[],
		) => {
			await app.context.internalAdapter.pushTestClockOutcomes(
				clockId,
				outcomes.map((outcome) => ({
					kind: "payment" as const,
					network: "mpesa",
					outcome,
				})),
			);
		};

		const queuedOutcomes = async (clockId: string) =>
			(await app.request<Clock>("GET", `/test_clocks/${clockId}`)).json
				.outcome_queue;

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const invoicesOf = async (subscriptionId: string) =>
			(
				await app.database.pool.query<Invoice>(
					`select id, status, total::int as total, amount_due::int as amount_due,
					        amount_paid::int as amount_paid, attempt_count,
					        extract(epoch from period_start)::int as period_start,
					        last_failure_code
					   from invoices where subscription_id = $1
					  order by period_start, id`,
					[stripPrefix(subscriptionId)],
				)
			).rows;

		const intentsOf = async (invoiceId: string) => {
			const { rows } = await app.database.pool.query<Intent>(
				`select pi.id, pi.status, pi.amount, coalesce(a.payer_identifier, pi.metadata->>'_senly_phone_number') as phone_number, pi.invoice_id from payment_intents pi
				  left join payment_attempts a on a.id = pi.latest_attempt_id
				  where pi.invoice_id = $1 order by pi.created_at, pi.id`,
				[stripPrefix(invoiceId)],
			);
			return rows;
		};

		const invoiceFor = async (subscriptionId: string, periodStart: Date) => {
			const found = (await invoicesOf(subscriptionId)).find(
				(invoice) => invoice.period_start === unix(periodStart),
			);
			expect(
				found,
				`no invoice for ${periodStart.toISOString()}`,
			).toBeDefined();
			return found!;
		};

		let phoneSeq = 0;
		const newCustomer = async (clockId: string) => {
			phoneSeq += 1;
			const customer = await app.customer(
				clockId,
				`2547100000${String(phoneSeq).padStart(2, "0")}`,
			);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "DARAJA",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
			return { customer, methodId: method.json.id };
		};

		const subscribe = async (
			customer: CustomerResponse,
			methodId: string,
		): Promise<Subscription> => {
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: methodId,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
			return created.json;
		};

		const subscribeAndPay = async (
			customer: CustomerResponse,
			methodId: string,
		) => {
			const created = await subscribe(customer, methodId);
			expect(created.status).toBe(SubscriptionStatus.INCOMPLETE);
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.id)],
			);
			expect(rows).toHaveLength(1);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${addPrefix("payment_intents", rows[0]!.id)}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
			await app.waitFor(
				() => getSubscription(created.id),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);
			return created;
		};

		const twoSubscriptionsRenewingApart = async (name: string) => {
			const clock = await app.clock(name, JAN_1);
			const { customer, methodId } = await newCustomer(clock.id);
			const a = await subscribeAndPay(customer, methodId);
			await app.advance(clock.id, JAN_15);
			const b = await subscribeAndPay(customer, methodId);
			expect((await getSubscription(a.id)).current_period_end).toBe(
				unix(FEB_1),
			);
			expect((await getSubscription(b.id)).current_period_end).toBe(
				unix(FEB_15),
			);
			return { clock, customer, methodId, a, b };
		};

		const failAFromFirstFebruary = async (name: string) => {
			const scene = await twoSubscriptionsRenewingApart(name);
			await queueOutcomes(scene.clock.id, ["insufficient_funds"]);
			await app.advance(scene.clock.id, FEB_1);
			expect(await queuedOutcomes(scene.clock.id)).toHaveLength(1);
			const renewal = await invoiceFor(scene.a.id, FEB_1);
			expect(renewal.status).toBe(InvoiceStatus.OPEN);
			const pay = await app.request(
				"POST",
				`/invoices/${addPrefix("invoices", renewal.id)}/pay`,
				{ payment_method_id: scene.methodId },
			);
			expect(pay.status, JSON.stringify(pay.json)).toBe(200);
			await app.waitFor(
				() => invoiceFor(scene.a.id, FEB_1),
				(row) => row.last_failure_code === "insufficient_funds",
			);
			await app.advance(scene.clock.id, new Date("2030-02-14T23:00:00Z"));
			expect(await queuedOutcomes(scene.clock.id)).toEqual([]);
			return scene;
		};

		const twoSubscriptionsRenewingTogether = async (name: string) => {
			const clock = await app.clock(name, JAN_1);
			const { customer, methodId } = await newCustomer(clock.id);
			const a = await subscribeAndPay(customer, methodId);
			const b = await subscribeAndPay(customer, methodId);
			expect(a.id).not.toBe(b.id);
			expect((await getSubscription(a.id)).current_period_end).toBe(
				unix(FEB_1),
			);
			expect((await getSubscription(b.id)).current_period_end).toBe(
				unix(FEB_1),
			);
			return { clock, customer, methodId, a, b };
		};

		it("a failure on A makes only A PAST_DUE and B can pay KES 1,500 on 15 Feb", async () => {
			const { clock, methodId, a, b } =
				await failAFromFirstFebruary("fail A only");

			expect((await getSubscription(a.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await getSubscription(b.id)).toMatchObject({
				status: SubscriptionStatus.ACTIVE,
				current_period_end: unix(FEB_15),
			});
			expect(await invoicesOf(b.id)).toHaveLength(1);

			await app.advance(clock.id, new Date("2030-02-15T00:00:30Z"));
			await payOpenSubscriptionInvoice(app, b.id, methodId);

			expect((await getSubscription(a.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await getSubscription(b.id)).toMatchObject({
				status: SubscriptionStatus.ACTIVE,
				current_period_start: unix(FEB_15),
			});
			const renewal = await invoiceFor(b.id, FEB_15);
			expect(renewal).toMatchObject({
				status: InvoiceStatus.PAID,
				total: PRO,
				amount_paid: PRO,
			});
			const intents = await intentsOf(renewal.id);
			expect(intents.map((intent) => [intent.status, intent.amount])).toEqual([
				[PaymentIntentStatus.SUCCEEDED, PRO],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("paying A's invoice returns only A to ACTIVE and changes nothing on B", async () => {
			const { clock, methodId, a, b } =
				await failAFromFirstFebruary("pay A only");
			const overdue = await invoiceFor(a.id, FEB_1);
			expect(overdue.status).toBe(InvoiceStatus.OPEN);
			const bBefore = {
				subscription: await getSubscription(b.id),
				invoices: await invoicesOf(b.id),
				intents: await Promise.all(
					(await invoicesOf(b.id)).map((invoice) => intentsOf(invoice.id)),
				),
			};

			await payOpenSubscriptionInvoice(app, a.id, methodId);
			await app.waitFor(
				() => getSubscription(a.id),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);

			expect((await invoiceFor(a.id, FEB_1)).status).toBe(InvoiceStatus.PAID);
			expect({
				subscription: await getSubscription(b.id),
				invoices: await invoicesOf(b.id),
				intents: await Promise.all(
					(await invoicesOf(b.id)).map((invoice) => intentsOf(invoice.id)),
				),
			}).toEqual(bBefore);
		}, 240_000);

		it("two subscriptions renewing in the same minute for one phone both end PAID with one KES 1,500 capture each", async () => {
			const { clock, customer, methodId, a, b } =
				await twoSubscriptionsRenewingTogether("same minute");

			await app.advance(clock.id, new Date("2030-02-01T00:00:30Z"));
			await Promise.all(
				[a, b].map((subscription) =>
					payOpenSubscriptionInvoice(app, subscription.id, methodId),
				),
			);

			const captures: Intent[] = [];
			for (const subscription of [a, b]) {
				const renewal = await invoiceFor(subscription.id, FEB_1);
				expect(renewal).toMatchObject({
					status: InvoiceStatus.PAID,
					total: PRO,
					amount_paid: PRO,
				});
				const intents = await intentsOf(renewal.id);
				expect(intents.map((intent) => [intent.status, intent.amount])).toEqual(
					[[PaymentIntentStatus.SUCCEEDED, PRO]],
				);
				captures.push(...intents);
			}
			expect(captures).toHaveLength(2);
			for (const capture of captures) {
				expect(capture.phone_number.replace(/^\+/, "")).toBe(
					customer.phone_number?.replace(/^\+/, ""),
				);
			}
			expect((await getSubscription(a.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			expect((await getSubscription(b.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("a busy answer for the second of those prompts does not count as a dunning attempt", async () => {
			const { clock, methodId, a, b } =
				await twoSubscriptionsRenewingTogether("busy second prompt");
			const internalAdapter = app.context.internalAdapter;
			const takeOutcome =
				internalAdapter.takeTestClockOutcome.bind(internalAdapter);
			let pushes = 0;
			const spy = vi
				.spyOn(internalAdapter, "takeTestClockOutcome")
				.mockImplementation(async (id, kind) => {
					if (kind === "payment") {
						pushes += 1;
						if (pushes === 2) {
							DarajaProviderError("500.001.1001", undefined, BUSY_MESSAGE);
						}
					}
					return takeOutcome(id, kind);
				});

			let renewals: { subscription: Subscription; invoice: Invoice }[];
			try {
				await app.advance(clock.id, new Date("2030-02-01T00:00:30Z"));
				expect(pushes).toBe(0);
				await payOpenSubscriptionInvoice(app, a.id, methodId);
				const invoice = await invoiceFor(b.id, FEB_1);
				const pay = await app.request(
					"POST",
					`/invoices/${addPrefix("invoices", invoice.id)}/pay`,
					{ payment_method_id: methodId },
				);
				expect(pay.status, JSON.stringify(pay.json)).toBe(200);
				renewals = await app.waitFor(
					async () =>
						Promise.all(
							[a, b].map(async (subscription) => ({
								subscription,
								invoice: await invoiceFor(subscription.id, FEB_1),
							})),
						),
					(rows) =>
						rows.some((row) => row.invoice.status === InvoiceStatus.PAID) &&
						rows.some((row) => row.invoice.last_failure_code !== null),
					120_000,
				);
			} finally {
				spy.mockRestore();
			}

			const busy = renewals.find(
				(row) => row.invoice.status !== InvoiceStatus.PAID,
			)!;
			const served = renewals.find(
				(row) => row.invoice.status === InvoiceStatus.PAID,
			)!;
			expect(pushes).toBe(2);
			expect(busy.invoice).toMatchObject({
				status: InvoiceStatus.OPEN,
				last_failure_code: "transaction_in_progress",
				attempt_count: 0,
			});
			expect((await getSubscription(busy.subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const busyAttempts = await app.database.pool.query<{
				status: string;
				code: string | null;
			}>(
				`select a.status, a.last_error->>'code' as code from payment_attempts a
				  join payment_intents pi on pi.id = a.payment_intent_id
				  where pi.invoice_id = $1 order by a.created_at, a.id`,
				[busy.invoice.id],
			);
			expect(busyAttempts.rows).toEqual([
				{ status: "FAILED", code: "transaction_in_progress" },
			]);
			expect(
				(await intentsOf(served.invoice.id)).map((intent) => [
					intent.status,
					intent.amount,
				]),
			).toEqual([[PaymentIntentStatus.SUCCEEDED, PRO]]);
			expect((await getSubscription(served.subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
		}, 300_000);

		it("a create request sent twice with the same idempotency key makes one subscription and one KES 1,500 invoice", async () => {
			const clock = await app.clock("create twice, keyed", JAN_1);
			const { customer, methodId } = await newCustomer(clock.id);
			const body = {
				customer_id: customer.id,
				payment_method_id: methodId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
			};
			const key = `create-${crypto.randomUUID()}`;

			const first = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				body,
				key,
			);
			const second = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				body,
				key,
			);

			expect(first.status, JSON.stringify(first.json)).toBe(201);
			expect(second.status, JSON.stringify(second.json)).toBeLessThan(300);
			expect(second.json.id).toBe(first.json.id);
			const subscriptions = await app.database.pool.query(
				"select id from subscriptions where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			expect(subscriptions.rows).toHaveLength(1);
			const invoices = await app.database.pool.query<{ total: number }>(
				"select total from invoices where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			expect(invoices.rows.map((invoice) => invoice.total)).toEqual([PRO]);
		}, 120_000);

		it("a create request sent twice with no key makes one subscription or refuses the second with a clear error", async () => {
			const clock = await app.clock("create twice, no key", JAN_1);
			const { customer, methodId } = await newCustomer(clock.id);
			const body = {
				customer_id: customer.id,
				payment_method_id: methodId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
			};

			const first = await app.request<
				Subscription & { error?: { code: string } }
			>("POST", "/subscriptions", body, null);
			const second = await app.request<
				Subscription & { error?: { code: string } }
			>("POST", "/subscriptions", body, null);

			const subscriptions = await app.database.pool.query(
				"select id from subscriptions where customer_id = $1",
				[stripPrefix(customer.id)],
			);
			expect(subscriptions.rows.length).toBeLessThanOrEqual(1);
			if (second.status < 300) {
				expect(first.status).toBeLessThan(300);
				expect(second.json.id).toBe(first.json.id);
			} else {
				expect(second.status).toBeGreaterThanOrEqual(400);
				expect(second.status).toBeLessThan(500);
				expect(second.json).toMatchObject({
					error: {
						code: expect.any(String),
						message: expect.any(String),
						action: expect.any(String),
					},
				});
			}
		}, 120_000);
	},
);
