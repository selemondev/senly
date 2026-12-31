import { BillingInterval, Currency, Product, Price } from "@senly/shared";
import { expect, test } from "vitest";

import { enqueueInvoicePaidEmail } from "@/core/invoices/paid-email";
import type { SmsMessage } from "@/core/sms/sender";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const integration = test.skipIf(testClockUnavailable() !== null);
const phone = "+254717123456";
async function finalizeInvoice(
	app: TestClockApp,
	customer_id: string,
	amount = 0,
) {
	const invoice = await app.request<{ id: string }>("POST", "/invoices", {
		customer_id,
		collection_method: "SEND_INVOICE",
		currency: Currency.KES,
	});
	expect(invoice.status, JSON.stringify(invoice.json)).toBe(201);
	const line = await app.request("POST", "/invoice_line_items", {
		invoice_id: invoice.json.id,
		description: "Monthly fee",
		currency: Currency.KES,
		quantity: 1,
		unit_amount: amount,
	});
	expect(line.status, JSON.stringify(line.json)).toBeLessThan(300);
	const result = await app.request<{
		id: string;
		number: string;
		status: string;
	}>("POST", `/invoices/${invoice.json.id}/finalize`, {});
	expect(result.status, JSON.stringify(result.json)).toBe(200);
	expect(result.json.status).toBe(amount ? "OPEN" : "PAID");
	return result.json;
}
integration(
	"billing SMS uses the customer phone, keeps contact details sealed and deduplicates paid invoice events without email",
	async () => {
		const sent: SmsMessage[] = [];
		const app = await createTestClockApp({
			email: null,
			sms: {
				async send(message) {
					sent.push(message);
					return { type: "accepted" };
				},
			},
			smsWriters: {
				invoiceFinalized(_, { defaults }) {
					return defaults.text;
				},
				invoicePaid({ invoice }) {
					return `Paid ${invoice.number} ${invoice.amountPaid.currency}`;
				},
			},
		});
		try {
			const clock = await app.clock();
			const customer = await app.customer(clock.id, phone);
			const invoice = await finalizeInvoice(app, customer.id);
			await enqueueInvoicePaidEmail(app.context, invoice.id);
			const queue = app.context.internalQueues?.sms;
			if (!queue) throw new Error("Missing SMS queue");
			const jobs = await app.waitFor(
				() => queue.getJobs(["completed", "failed"]),
				(rows) => rows.length >= 2,
				5000,
			);
			expect(sent.map((m) => m.to)).toEqual([phone, phone]);
			expect(sent.map((m) => m.text)).toContain(`Paid ${invoice.number} KES`);
			expect(sent.map((m) => m.text)).toContainEqual(
				expect.stringContaining(`Invoice ${invoice.number} is ready`),
			);
			expect(jobs).toHaveLength(2);
			for (const job of jobs) {
				expect(JSON.stringify(job.data)).not.toContain(phone);
				expect(JSON.stringify(job.data)).not.toContain(invoice.number);
			}
		} finally {
			await app.teardown();
		}
	},
	120000,
);

integration(
	"only the configured receipt is queued and delivery stops after a phone change",
	async () => {
		const sent: SmsMessage[] = [];
		const app = await createTestClockApp({
			sms: {
				async send(message) {
					sent.push(message);
					return { type: "accepted" };
				},
			},
			smsWriters: {
				invoicePaid() {
					return "Paid";
				},
			},
		});
		try {
			const clock = await app.clock();
			const customer = await app.customer(clock.id, phone);
			const queue = app.context.internalQueues?.sms;
			if (!queue) throw new Error("Missing SMS queue");
			await queue.pause();
			await finalizeInvoice(app, customer.id);
			const pending = await queue.getWaiting();
			expect(pending.map((job) => job.name)).toEqual(["sms:invoice.paid"]);
			await app.context.internalAdapter.updateCustomer(customer.id, {
				phone_number: "+254717654321",
			});
			await queue.resume();
			await app.waitFor(
				() => queue.getCompletedCount(),
				(n) => n === 1,
				5000,
			);
			expect(sent).toEqual([]);
		} finally {
			await app.teardown();
		}
	},
	120000,
);

integration(
	"trial, scheduled cancellation and period-end cancellation each send one SMS",
	async () => {
		const sent: SmsMessage[] = [];
		const app = await createTestClockApp({
			sms: {
				async send(message) {
					sent.push(message);
					return { type: "accepted" };
				},
			},
			smsWriters: {
				subscriptionTrialEnding() {
					return "Trial ending";
				},
				subscriptionCancelScheduled() {
					return "Scheduled";
				},
				subscriptionCanceled() {
					return "Canceled";
				},
			},
		});
		try {
			const clock = await app.clock();
			const customer = await app.customer(clock.id, phone);
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Trial",
				type: Product.SERVICE,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 150000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{ customer_id: customer.id, phone_number: phone },
			);
			const sub = await app.request<{ id: string }>("POST", "/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.json.id, quantity: 1 }],
				trial_period_days: 14,
				payment_method_id: method.json.id,
			});
			expect(sub.status, JSON.stringify(sub.json)).toBeLessThan(300);
			await app.advance(clock.id, new Date("2030-01-12T11:00:00Z"));
			await app.waitFor(
				async () => sent.map((m) => m.text),
				(texts) => texts.includes("Trial ending"),
				5000,
			);
			const scheduled = await app.request(
				"POST",
				`/subscriptions/${sub.json.id}/cancel`,
				{ cancel_at_period_end: true },
			);
			expect(scheduled.status, JSON.stringify(scheduled.json)).toBe(200);
			await app.waitFor(
				async () => sent.map((m) => m.text),
				(texts) => texts.includes("Scheduled"),
				5000,
			);
			await app.advance(clock.id, new Date("2030-01-15T11:00:00Z"));
			await app.waitFor(
				async () => sent.map((m) => m.text),
				(texts) => texts.includes("Canceled"),
				5000,
			);
			expect(sent.map((m) => m.text)).toEqual([
				"Trial ending",
				"Scheduled",
				"Canceled",
			]);
		} finally {
			await app.teardown();
		}
	},
	120000,
);

integration(
	"a failed payment on a one-off invoice texts the customer and has no subscription ID",
	async () => {
		const sent: SmsMessage[] = [];
		const app = await createTestClockApp({
			sms: {
				async send(message) {
					sent.push(message);
					return { type: "accepted" };
				},
			},
			smsWriters: {
				invoicePaymentFailed({ subscription, invoice }) {
					return `${subscription.id ?? "One-off"} ${invoice.number} ${invoice.amountDue.currency} ${invoice.amountDue.amount}`;
				},
			},
		});
		try {
			const clock = await app.clock();
			const customer = await app.customer(clock.id, phone);
			const invoice = await finalizeInvoice(app, customer.id, 5000);
			const outcome = await app.request(
				"POST",
				`/test_clocks/${clock.id}/outcomes`,
				{
					outcomes: [
						{
							kind: "payment",
							network: "mpesa",
							outcome: "insufficient_funds",
						},
					],
				},
			);
			expect(outcome.status, JSON.stringify(outcome.json)).toBe(200);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{ customer_id: customer.id, phone_number: phone },
			);
			const pay = await app.request("POST", `/invoices/${invoice.id}/pay`, {
				payment_method_id: method.json.id,
			});
			expect(pay.status, JSON.stringify(pay.json)).toBe(200);
			await app.waitFor(
				async () => sent.length,
				(n) => n > 0,
				5000,
			);
			expect(sent).toMatchObject([
				{ to: phone, text: `One-off ${invoice.number} KES 5000` },
			]);
		} finally {
			await app.teardown();
		}
	},
	120000,
);
