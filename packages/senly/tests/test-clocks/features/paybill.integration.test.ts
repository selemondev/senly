// Paybill payments on a test clock: the simulator posts C2B validation, then confirmation only if accepted.
import { PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const PRICE = 25_000;

type Invoice = {
	id: string;
	number: string | null;
	status: string;
	total: number;
	amount_due: number;
	amount_paid: number;
};

describe.skipIf(unavailable !== null)(
	"paybill on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const getInvoice = async (id: string) =>
			(await app.request<Invoice>("GET", `/invoices/${id}`)).json;

		/** A clocked customer on a send-invoice subscription, with its first invoice OPEN and numbered. */
		const openInvoiceOnClock = async (name: string, phone: string) => {
			const clock = await app.clock(name, new Date("2030-01-01T00:00:00Z"));
			const customer = await app.customer(clock.id, phone);
			const product = await created<{ id: string }>("/products", {
				name: `${name} plan`,
				type: "service",
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: "KES",
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const subscription = await created<{ id: string }>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
			});
			const [draft] = (
				await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${subscription.id}&limit=10`,
				)
			).json.data;
			if (!draft) throw new Error("The subscription created no invoice");
			// A send-invoice draft auto-finalizes only at period end, so the merchant finalizes it now.
			const invoice = await created<Invoice>(
				`/invoices/${draft.id}/finalize`,
				{},
			);
			expect(invoice.status).toBe("OPEN");
			if (!invoice.number) throw new Error("The open invoice has no number");
			return {
				clock,
				customer,
				invoice: { ...invoice, number: invoice.number },
			};
		};

		/** C2B validation results the instance answered, captured from its runtime events. */
		const captureValidations = () => {
			const seen: SenlyRuntimeEvent[] = [];
			const stop = app.context.runtimeEvents.subscribe((event) => {
				if (event.type === "daraja.c2b.validation.processed") seen.push(event);
			});
			return { seen, stop };
		};

		it("pays the open invoice when the paybill account is its number", async () => {
			const { clock, customer, invoice } = await openInvoiceOnClock(
				"paybill",
				"254708000001",
			);
			expect(invoice.amount_due).toBe(PRICE);

			const paid = await app.senly.testClocks.simulatePaybill({
				id: clock.id,
				account: invoice.number,
				amount: invoice.amount_due,
				phone: "254708000001",
			});
			expect(paid).toMatchObject({ matched: true, invoice_id: invoice.id });

			const settled = await app.waitFor(
				() => getInvoice(invoice.id),
				(row) => row.status === "PAID",
			);
			expect(settled).toMatchObject({ amount_paid: PRICE, amount_due: 0 });

			const receipt =
				await app.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
					PaymentProviders.DARAJA,
					paid.trans_id,
				);
			expect(receipt?.matched_invoice_id).toBe(stripPrefix(invoice.id));

			const paidEvents = (await app.events("invoice.paid")).filter(
				(event) =>
					stripPrefix(event.object_id ?? "") === stripPrefix(invoice.id),
			);
			expect(paidEvents).toHaveLength(1);

			const intents = (
				await app.request<{ data: { amount: number; status: string }[] }>(
					"GET",
					`/payment_intents?customer_id=${customer.id}&limit=10`,
				)
			).json.data;
			expect(intents.map((intent) => [intent.status, intent.amount])).toEqual([
				["SUCCEEDED", PRICE],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		it("rejects an unknown paybill account with C2B00012 and confirms nothing", async () => {
			const { clock, customer, invoice } = await openInvoiceOnClock(
				"unknown account",
				"254708100001",
			);
			const validations = captureValidations();
			const confirmedBefore = (await app.events()).length;

			const rejected = await app.senly.testClocks
				.simulatePaybill({
					id: clock.id,
					account: "NOSUCHACCOUNT",
					amount: invoice.amount_due,
					phone: "254708100001",
				})
				.finally(validations.stop);
			expect(rejected).toMatchObject({ matched: false, invoice_id: null });

			expect(validations.seen).toHaveLength(1);
			expect(validations.seen[0]?.data).toMatchObject({
				details: {
					validation_response: { ResultCode: "C2B00012" },
				},
			});
			expect(
				await app.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
					PaymentProviders.DARAJA,
					rejected.trans_id,
				),
			).toBeNull();

			expect(await getInvoice(invoice.id)).toMatchObject({
				status: "OPEN",
				amount_paid: 0,
				amount_due: PRICE,
			});
			const intents = (
				await app.request<{ data: unknown[] }>(
					"GET",
					`/payment_intents?customer_id=${customer.id}&limit=10`,
				)
			).json.data;
			expect(intents).toEqual([]);
			expect((await app.events()).length).toBe(confirmedBefore);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);
	},
);
