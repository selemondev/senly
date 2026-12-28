import {
	CollectionMethod,
	CreditNoteOutcome,
	Currency,
	InvoiceStatus,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
	type JsonObject,
} from "@/test-support/test-clock-harness";

describe.skipIf(testClockUnavailable() !== null)(
	"Credit notes beside a pending refund",
	() => {
		let app: TestClockApp;
		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120000);
		afterAll(async () => {
			await app?.teardown();
		}, 120000);
		const create = async (path: string, body: JsonObject) => {
			const result = await app.request<{ id: string }>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};
		test("a pending refund blocks a second refund through a credit note and leaves the invoice unchanged", async () => {
			const clock = await app.clock("Credit note with a pending refund");
			const phone = "254700500001";
			const customer = await app.customer(clock.id, phone);
			const draft = await create("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			await create("/invoice_line_items", {
				invoice_id: draft.id,
				currency: Currency.KES,
				unit_amount: 2000,
				quantity: 1,
				description: "Prepaid service",
			});
			await create(`/invoices/${draft.id}/finalize`, {});
			const intent = await create("/payment_intents", {
				amount: 2000,
				currency: Currency.KES,
				customer_id: customer.id,
				invoice_id: draft.id,
				phone_number: "+" + phone,
			});
			await create(`/payment_intents/${intent.id}/confirm`, {});
			const store = app.context.internalAdapter;
			const readInvoice = () => store.findInvoiceById(draft.id);
			await app.waitFor(
				readInvoice,
				(invoice) => invoice?.status === InvoiceStatus.PAID,
			);
			const pending = await app.request<{ id: string; status: string }>(
				"POST",
				"/refunds",
				{ payment_intent_id: intent.id, amount: 500 },
			);
			expect(pending, JSON.stringify(pending.json)).toMatchObject({
				status: 201,
				json: { status: RefundStatus.PENDING },
			});
			const rejected = await app.request("POST", "/credit_notes", {
				invoice_id: draft.id,
				outcome: CreditNoteOutcome.REFUND,
				amount: 500,
			});
			expect(rejected, JSON.stringify(rejected.json)).toMatchObject({
				status: 409,
				json: { error: { code: "REFUND_ALREADY_IN_FLIGHT" } },
			});
			expect(
				(
					await app.database.pool.query(
						"select id,status from refunds where payment_intent_id=$1",
						[stripPrefix(intent.id)],
					)
				).rows,
			).toEqual([
				{ id: stripPrefix(pending.json.id), status: RefundStatus.PENDING },
			]);
			expect(
				(
					await app.database.pool.query(
						"select id from credit_notes where invoice_id=$1",
						[stripPrefix(draft.id)],
					)
				).rows,
			).toEqual([]);
			expect(await readInvoice()).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 2000,
				amount_due: 0,
			});
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120000);
	},
);
