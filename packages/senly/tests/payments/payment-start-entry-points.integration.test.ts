import {
	BillingInterval,
	CheckoutSessionStatus,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const KES_1500 = 150_000;
const PAYBILL = "174379";

type Attempt = {
	amount: string;
	currency: string;
	payment_intent_id: string;
	account: string;
};
type Json = string | number | undefined | Json[] | { [key: string]: Json };

describe.skipIf(skip !== null)(
	"each payment start writes one attempt (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: { [key: string]: Json },
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const buyer = async () => {
			seq += 1;
			const phone = `+2547080020${String(seq).padStart(2, "0")}`;
			const clock = await app.clock(`one attempt ${seq}`, START);
			const customer = await app.customer(clock.id, phone);
			return { clock, customer, phone };
		};

		const attemptsOf = async (customerId: string) =>
			(
				await app.database.pool.query<Attempt>(
					`select a.amount::text as amount, a.currency, a.payment_intent_id::text, a.account
					   from payment_attempts a
					   join payment_intents i on i.id = a.payment_intent_id
					  where i.customer_id = $1`,
					[stripPrefix(customerId)],
				)
			).rows;

		const openInvoice = async (customerId: string) => {
			const { internalAdapter } = app.database;
			const draft = await internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Pro plan, March",
				quantity: 1,
				unit_amount: KES_1500,
				currency: Currency.KES,
			});
			const open = await internalAdapter.finalizeInvoice(draft.id);
			if (!open) throw new Error("the invoice did not finalize");
			expect(open.amount_due).toBe(KES_1500);
			return open;
		};

		const paidInvoice = (invoiceId: string) =>
			app.waitFor(
				() => app.database.internalAdapter.findInvoiceById(invoiceId),
				(row) => row?.status === InvoiceStatus.PAID,
			);

		const succeededIntent = (intentId: string) =>
			app.waitFor(
				() => app.database.internalAdapter.findPaymentIntentById(intentId),
				(row) => row?.status === PaymentIntentStatus.SUCCEEDED,
			);

		const oneAttempt = async (customerId: string, amount = KES_1500) => {
			const attempts = await attemptsOf(customerId);
			expect(attempts).toEqual([
				{
					amount: String(amount),
					currency: Currency.KES,
					payment_intent_id: expect.any(String),
					account: PAYBILL,
				},
			]);
			return attempts;
		};

		const recurringPrice = async (unitAmount: number) => {
			const product = await created<{ id: string }>("/products", {
				name: `Pro plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const subscriptionInvoices = async (subscriptionId: string) =>
			(
				await app.request<{
					data: { id: string; status: string; amount_paid: number }[];
				}>("GET", `/invoices?subscription_id=${subscriptionId}&limit=10`)
			).json.data;

		const subscribed = async (
			clockId: string,
			customerId: string,
			phone: string,
			charge: "auto" | "pay",
		) => {
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customerId,
				phone_number: phone,
			});
			const price = await recurringPrice(KES_1500);
			const subscription = await created<{ id: string }>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: 1 }],
				payment_method_id: method.id,
				trial_period_days: charge === "auto" ? 14 : undefined,
			});
			if (charge === "auto") {
				await app.advance(clockId, new Date("2030-01-15T01:00:00Z"));
			} else {
				const [open] = await subscriptionInvoices(subscription.id);
				if (!open) throw new Error("the subscription has no first invoice");
				await created(`/invoices/${open.id}/pay`, {
					payment_method_id: method.id,
				});
			}
			const paid = await app.waitFor(
				() => subscriptionInvoices(subscription.id),
				(rows) =>
					rows.some(
						(row) =>
							row.status === InvoiceStatus.PAID && row.amount_paid === KES_1500,
					),
			);
			return { subscription, paid };
		};

		const confirmedIntent = async (customerId: string, phone: string) => {
			const invoice = await openInvoice(customerId);
			const intent = await created<{ id: string }>("/payment_intents", {
				customer_id: customerId,
				invoice_id: invoice.id,
				amount: KES_1500,
				currency: Currency.KES,
				phone_number: phone,
			});
			return { invoice, intent };
		};

		test("intent confirm writes one attempt for a KES 1,500 invoice", async () => {
			const { customer, phone } = await buyer();
			const { invoice, intent } = await confirmedIntent(customer.id, phone);

			await created(`/payment_intents/${intent.id}/confirm`, {});

			await paidInvoice(invoice.id);
			await oneAttempt(customer.id);
		}, 90_000);

		test("a repeated confirm with the same idempotency key writes no second attempt", async () => {
			const { customer, phone } = await buyer();
			const { intent } = await confirmedIntent(customer.id, phone);
			const key = `pay-${crypto.randomUUID()}`;

			const first = await app.request(
				"POST",
				`/payment_intents/${intent.id}/confirm`,
				{},
				key,
			);
			const second = await app.request(
				"POST",
				`/payment_intents/${intent.id}/confirm`,
				{},
				key,
			);

			expect(second.status, JSON.stringify(second.json)).toBe(first.status);
			expect(second.json).toEqual(first.json);
			await succeededIntent(intent.id);
			await oneAttempt(customer.id);
		}, 90_000);

		test("checkout session pay writes one attempt for a KES 1,500 charge", async () => {
			const { customer, phone } = await buyer();
			const product = await created<{ id: string }>("/products", {
				name: `Field guide ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: KES_1500,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const session = await created<{ id: string; public_token: string }>(
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: phone },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			await app.waitFor(
				async () =>
					(
						await app.request<{ status: string }>(
							"GET",
							`/checkout/sessions/${session.id}`,
						)
					).json,
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			await oneAttempt(customer.id);
		}, 90_000);

		test("invoice pay writes one attempt, and a repeat with the same idempotency key writes none", async () => {
			const { customer, phone } = await buyer();
			const invoice = await openInvoice(customer.id);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: phone,
			});
			const key = `pay-${crypto.randomUUID()}`;
			const pay = () =>
				app.request(
					"POST",
					`/invoices/${invoice.id}/pay`,
					{ payment_method_id: method.id },
					key,
				);

			const first = await pay();
			expect(first.status, JSON.stringify(first.json)).toBe(200);
			const second = await pay();
			expect(second.status, JSON.stringify(second.json)).toBe(200);

			await paidInvoice(invoice.id);
			await oneAttempt(customer.id);
		}, 90_000);

		test("payment link pay writes one attempt for a KES 1,500 invoice", async () => {
			const { customer, phone } = await buyer();
			const invoice = await openInvoice(customer.id);
			const token =
				await app.database.internalAdapter.ensureInvoicePaymentToken(
					stripPrefix(invoice.id),
				);

			const paid = await app.request("POST", `/pay/${token}`, {
				phone_number: phone,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			await paidInvoice(invoice.id);
			await oneAttempt(customer.id);
		}, 90_000);

		test("the auto-charge worker writes one attempt for a KES 1,500 subscription invoice", async () => {
			const { clock, customer, phone } = await buyer();

			const { paid } = await subscribed(clock.id, customer.id, phone, "auto");

			expect(
				paid.map(({ status, amount_paid }) => ({ status, amount_paid })),
			).toContainEqual({ status: InvoiceStatus.PAID, amount_paid: KES_1500 });
			await oneAttempt(customer.id);
		}, 120_000);

		test("a subscription upgrade writes one attempt for its KES 1,500 proration invoice", async () => {
			const { clock, customer, phone } = await buyer();
			const { subscription } = await subscribed(
				clock.id,
				customer.id,
				phone,
				"pay",
			);
			const top = await recurringPrice(KES_1500 * 2);

			const updated = await app.request(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{
					items: [{ price_id: top.id, quantity: 1 }],
					proration_behavior: "ALWAYS_INVOICE",
				},
			);
			expect(updated.status, JSON.stringify(updated.json)).toBe(200);

			const invoices = await app.waitFor(
				() => subscriptionInvoices(subscription.id),
				(rows) =>
					rows.filter(
						(row) =>
							row.status === InvoiceStatus.PAID && row.amount_paid === KES_1500,
					).length === 2,
			);
			expect(invoices.map(({ amount_paid }) => amount_paid).sort()).toEqual([
				KES_1500,
				KES_1500,
			]);
			const attempts = await attemptsOf(customer.id);
			expect(attempts.map(({ amount }) => amount).sort()).toEqual([
				String(KES_1500),
				String(KES_1500),
			]);
			expect(new Set(attempts.map((row) => row.payment_intent_id)).size).toBe(
				2,
			);
		}, 120_000);

		test("a portal phone confirmation writes one attempt", async () => {
			const { customer, phone } = await buyer();
			const portal = await app.request<{ token: string }>(
				"POST",
				"/customer_portal/sessions",
				{ customer_id: customer.id, expires_in: 3600 },
			);
			expect(portal.status, JSON.stringify(portal.json)).toBe(201);

			const started = await app.request<{ payment_intent_id: string }>(
				"POST",
				`/customer_portal/${portal.json.token}/payment_methods`,
				{ phone_number: phone },
			);
			expect(started.status, JSON.stringify(started.json)).toBe(202);

			await succeededIntent(started.json.payment_intent_id);
			await oneAttempt(customer.id, 100);
		}, 90_000);
	},
);
