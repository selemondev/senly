import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type Invoice = {
	id: string;
	status: string;
	total: number;
	tax: number;
	amount_paid: number;
	amount_due: number;
	balance_applied: number;
};

describe.skipIf(skip !== null)(
	"VAT on an invoice paid from the balance and by mobile money (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		it("KES 740 from the balance plus KES 1,000 by mobile money on a KES 1,740 invoice records exactly KES 240 of VAT", async () => {
			const clock = await app.clock("balance vat");
			const customer = await app.customer(clock.id, "+254709300001");
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "mobile",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBe(201);
			const granted = await app.request(
				"POST",
				`/customers/${customer.id}/balance_transactions`,
				{
					amount: 74_000,
					currency: Currency.KES,
					description: "Goodwill credit",
				},
			);
			expect(granted.status, JSON.stringify(granted.json)).toBe(201);
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Pro",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 150_000,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await app.request("POST", "/invoice_line_items", {
				invoice_id: draft.json.id,
				price_id: price.json.id,
				description: "Pro",
				quantity: 1,
				unit_amount: 150_000,
				currency: Currency.KES,
			});
			const finalized = await app.request<Invoice>(
				"POST",
				`/invoices/${draft.json.id}/finalize`,
				{ auto_advance: false },
			);
			expect(finalized.status, JSON.stringify(finalized.json)).toBe(200);
			const open = (
				await app.request<Invoice>("GET", `/invoices/${draft.json.id}`)
			).json;
			expect(open).toMatchObject({
				status: InvoiceStatus.OPEN,
				total: 174_000,
				tax: 24_000,
				balance_applied: 74_000,
				amount_due: 100_000,
			});

			const paying = await app.request("POST", `/invoices/${open.id}/pay`, {
				payment_method_id: method.json.id,
			});
			expect(paying.status, JSON.stringify(paying.json)).toBe(200);
			const paid = await app.waitFor(
				async () =>
					(await app.request<Invoice>("GET", `/invoices/${open.id}`)).json,
				(row) => row.status === InvoiceStatus.PAID,
			);

			expect(paid).toMatchObject({
				amount_paid: 174_000,
				balance_applied: 74_000,
			});
			const { rows } = await app.database.pool.query<{ vat: number }>(
				`select coalesce(sum(case when direction = 'CREDIT' then amount else -amount end), 0)::int as vat
				   from ledger_entries where account = 'VAT_PAYABLE'`,
			);
			expect(rows[0]!.vat).toBe(24_000);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 180_000);
	},
);
