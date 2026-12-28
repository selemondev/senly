import {
	CollectionMethod,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

describe.skipIf(testClockUnavailable() !== null)(
	"simulated invoice payments",
	() => {
		let app: TestClockApp;
		beforeAll(async () => {
			app = await createTestClockApp({
				baseURL: "https://merchant.example",
				providers: { mobile: testDarajaProvider(darajaFixtureEnv()) },
			});
		}, 120000);
		afterAll(async () => {
			await app?.teardown();
		}, 60000);
		const payInvoice = (id: string, payment_method_id: string) =>
			app.request("POST", "/invoices/" + id + "/pay", { payment_method_id });
		const intentFor = async (invoiceId: string) => {
			const invoice =
				await app.context.internalAdapter.findInvoiceById(invoiceId);
			return invoice?.payment_intent_id
				? app.context.internalAdapter.findPaymentIntentById(
						invoice.payment_intent_id,
					)
				: null;
		};

		it("fails on insufficient funds, then succeeds with a queued success, all without Safaricom", async () => {
			const internalAdapter = app.context.internalAdapter;
			const clock = await app.clock(
				"simulator",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "+254708000002");
			const paymentMethod = await internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254708000002" },
				provider: "mobile",
			});
			const invoice = await internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await internalAdapter.createInvoiceItem({
				invoice_id: invoice.id,
				description: "Book",
				quantity: 1,
				unit_amount: 10000,
				currency: "KES",
			});
			await internalAdapter.finalizeInvoice(invoice.id);
			const first = await payInvoice(invoice.id, paymentMethod.id);
			expect(first.status).toBe(200);

			const failed = await app.waitFor(
				() => intentFor(invoice.id),
				(intent) => intent?.latest_attempt?.status === "FAILED",
			);
			expect(failed?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			expect(failed?.test_clock_id).toBe(clock.id);
			expect(failed?.latest_attempt?.last_error).toMatchObject({
				type: "payment_error",
				code: "insufficient_funds",
				provider_code: "1",
			});

			const attempt = await internalAdapter.findPaymentAttempt(
				failed!.latest_attempt!.id,
			);
			expect(
				await internalAdapter.findSimulatedResult(
					clock.id,
					attempt!.provider_reference!,
				),
			).toBeTruthy();
			await internalAdapter.pushTestClockOutcomes(clock.id, [
				{ kind: "payment", network: "mpesa", outcome: "success" },
			]);
			const second = await payInvoice(invoice.id, paymentMethod.id);
			expect(second.status).toBe(200);

			const paid = await app.waitFor(
				() => internalAdapter.findInvoiceById(invoice.id),
				(row) => row?.status === InvoiceStatus.PAID,
			);
			expect(paid?.amount_paid).toBe(10000);
			expect(await intentFor(invoice.id)).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
			});

			expect(app.safaricomCalls()).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 90000);
	},
);
