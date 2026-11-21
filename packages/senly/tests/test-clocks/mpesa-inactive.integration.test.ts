import {
	BillingInterval,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { paymentMethodCreateRequestSchema } from "@/core/schemas";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

describe.skipIf(skip !== null)(
	"test-clock payments while M-PESA is inactive (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({ mpesa: "inactive" });
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const seedOpenInvoice = async (clockId: string | null, phone: string) => {
			const internalAdapter = app.database.internalAdapter;
			const customer = await internalAdapter.createCustomer({
				email: `inactive-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Akinyi",
				phone_number: phone,
				test_clock_id: clockId ?? undefined,
			});
			const paymentMethod = await internalAdapter.createPaymentMethod(
				paymentMethodCreateRequestSchema.parse({
					customer_id: customer.id,
					phone_number: phone,
					provider: PaymentProviders.DARAJA,
				}),
			);
			const invoice = await internalAdapter.createInvoice({
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await app.database.pool.query(
				`update invoices
				   set status = 'OPEN', number = 'INV-' || substr(md5(id::text), 1, 8), subtotal = 10000, total = 10000, amount_due = 10000,
				       finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id)],
			);
			return { invoiceId: invoice.id, paymentMethodId: paymentMethod.id };
		};

		test("an invoice payment on a test clock succeeds through the simulator without a Safaricom call", async () => {
			expect(app.context.paymentRegistry.has(PaymentProviders.DARAJA)).toBe(
				false,
			);
			const clock = await app.clock("inactive mpesa");
			await app.database.internalAdapter.pushTestClockOutcomes(clock.id, [
				{ kind: "payment", outcome: "success" },
			]);
			const { invoiceId, paymentMethodId } = await seedOpenInvoice(
				clock.id,
				"+254708000101",
			);

			const paid = await app.request("POST", `/invoices/${invoiceId}/pay`, {
				payment_method_id: paymentMethodId,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);

			const invoice = await app.waitFor(
				() => app.database.internalAdapter.findInvoiceById(invoiceId),
				(row) => row?.status === InvoiceStatus.PAID,
			);
			expect(invoice?.amount_paid).toBe(10000);
			expect(
				await app.database.internalAdapter.findPaymentIntentById(
					invoice?.payment_intent_id ?? "",
				),
			).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				test_clock_id: clock.id,
			});
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);

		test("a subscription on a test clock is auto-charged at trial end through the simulator without a Safaricom call", async () => {
			const clock = await app.clock(
				"inactive mpesa renewal",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000103");
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Pro plan",
				type: Product.SERVICE,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 25_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{ customer_id: customer.id, phone_number: "+254708000103" },
			);
			const subscription = await app.request<{ id: string; status: string }>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					items: [{ price_id: price.json.id, quantity: 1 }],
					payment_method_id: method.json.id,
					trial_period_days: 14,
				},
			);
			expect(subscription.json.status, JSON.stringify(subscription.json)).toBe(
				"TRIALING",
			);

			await app.advance(clock.id, new Date("2030-01-15T01:00:00Z"));

			const invoices = await app.request<{
				data: { status: string; amount_paid: number }[];
			}>("GET", `/invoices?subscription_id=${subscription.json.id}&limit=10`);
			expect(invoices.json.data).toMatchObject([
				{ status: "PAID", amount_paid: 25_000 },
			]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		test("an invoice payment off a test clock is refused with PAYMENT_METHOD_INACTIVE and creates no payment intent", async () => {
			const { invoiceId, paymentMethodId } = await seedOpenInvoice(
				null,
				"+254708000102",
			);

			const refused = await app.request<{ error: { code: string } }>(
				"POST",
				`/invoices/${invoiceId}/pay`,
				{ payment_method_id: paymentMethodId },
			);

			expect([refused.status, refused.json.error.code]).toEqual([
				400,
				"PAYMENT_METHOD_INACTIVE",
			]);
			expect(
				(
					await app.database.pool.query(
						"select id from payment_intents where invoice_id = $1",
						[stripPrefix(invoiceId)],
					)
				).rows,
			).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 90_000);
	},
);
