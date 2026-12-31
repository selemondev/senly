import {
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const MINUTE_MS = 60_000;

type Invoice = {
	id: string;
	status: string;
	amount_due: number;
	amount_paid: number;
	payment_intent_id: string | null;
};

describe.skipIf(skip !== null)(
	"no response on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		it("fails the payment through the status check five minutes after the push", async () => {
			const clock = await app.clock("no response", START);
			const customer = await app.customer(clock.id, "254708000003");
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{ customer_id: customer.id, phone_number: "+254708000003" },
			);
			expect(method.status, JSON.stringify(method.json)).toBe(201);

			const draft = await app.request<Invoice>("POST", "/invoices", {
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				currency: Currency.KES,
			});
			expect(draft.status, JSON.stringify(draft.json)).toBe(201);
			const item = await app.request("POST", "/invoice_line_items", {
				invoice_id: draft.json.id,
				description: "Annual licence",
				unit_amount: 25_000,
				currency: Currency.KES,
			});
			expect(item.status, JSON.stringify(item.json)).toBe(201);
			const open = await app.request<Invoice>(
				"POST",
				`/invoices/${draft.json.id}/finalize`,
				{ auto_advance: false },
			);
			expect(open.json).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_due: 25_000,
			});

			const paid = await app.request("POST", `/invoices/${draft.json.id}/pay`, {
				payment_method_id: method.json.id,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);

			const intentOf = async () => {
				const invoice = await app.context.internalAdapter.findInvoiceById(
					draft.json.id,
				);
				return invoice?.payment_intent_id
					? app.context.internalAdapter.findPaymentIntentById(
							invoice.payment_intent_id,
						)
					: null;
			};
			const pushed = await app.waitFor(intentOf, (intent) =>
				Boolean(
					intent?.latest_attempt && intent.latest_attempt.status !== "STARTED",
				),
			);
			expect(pushed?.test_clock_id).toBe(clock.id);
			expect(pushed?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(pushed?.latest_attempt?.status).toBe("PENDING");

			await app.advance(clock.id, new Date(START.getTime() + 4 * MINUTE_MS));
			expect((await intentOf())?.status).toBe(pushed?.status);
			expect(await app.events(EventsEnum.PAYMENT_INTENT_FAILED)).toEqual([]);

			await app.advance(clock.id, new Date(START.getTime() + 5 * MINUTE_MS));
			const failed = await intentOf();
			expect(failed).toMatchObject({
				id: pushed?.id,
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				latest_attempt: {
					status: "FAILED",
					last_error: {
						type: "payment_error",
						code: "customer_unreachable",
						message:
							"M-PESA could not reach the phone, or the customer did not enter a PIN in time.",
						action:
							"Show the customer message on the checkout screen and offer a new attempt.",
						agent: {
							retry: "new_attempt",
							needs_customer: true,
							instruction: expect.stringContaining(
								"POST /payment_intents/:id/confirm",
							),
						},
						url: "https://senly.dev/docs/errors/customer-unreachable",
						provider_code: "1037",
						timestamp: expect.any(String),
					},
				},
			});
			await app.advance(clock.id, new Date(START.getTime() + 10 * MINUTE_MS));
			const failedEvents = await app.events(EventsEnum.PAYMENT_INTENT_FAILED);
			expect(failedEvents[0]?.data.error).toEqual(
				failed?.latest_attempt?.last_error,
			);
			expect(
				(await app.events(EventsEnum.PAYMENT_INTENT_FAILED)).map(
					(event) => event.object_id,
				),
			).toEqual([failed?.id.replace(/^pi_/, "")]);

			const invoice = await app.request<Invoice>(
				"GET",
				`/invoices/${draft.json.id}`,
			);
			expect(invoice.json).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_paid: 0,
				amount_due: 25_000,
			});
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toHaveLength(0);
		}, 120_000);
	},
);
