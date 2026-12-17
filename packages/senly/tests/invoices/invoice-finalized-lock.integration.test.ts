import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	billingAppUnavailable,
	startBillingApp,
	type BillingApp,
} from "../discounts/billing-app";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json | undefined };

type Invoice = {
	id: string;
	status: string;
	number: string | null;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_paid: number;
	amount_due: number;
	description: string | null;
	paid_at: number | null;
	voided_at: number | null;
	lines: { id: string; amount: number }[];
};
type Subscription = { id: string; status: string };
type PaymentIntent = { id: string };
type ApiFailure = { error: { code: string; status: number } };

const KES_1_500 = 150_000;

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive("a finalized invoice stays as it was (PostgreSQL)", () => {
	let app: BillingApp;
	let seq = 0;

	beforeAll(async () => {
		app = await startBillingApp("pg");
	}, 300_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const created = async <T>(path: string, body: JsonObject): Promise<T> => {
		const result = await app.request<T>("POST", path, body);
		expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
		return result.json;
	};

	const newCustomer = () => {
		seq += 1;
		return created<{ id: string }>("/customers", {
			email: `locked-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
	};

	const retrieve = async (invoiceId: string) => {
		const result = await app.request<Invoice>("GET", `/invoices/${invoiceId}`);
		expect(result.status, JSON.stringify(result.json)).toBe(200);
		return result.json;
	};

	const openInvoice = async () => {
		const customer = await newCustomer();
		const invoice = await created<Invoice>("/invoices", {
			customer_id: customer.id,
			collection_method: "SEND_INVOICE",
			currency: Currency.KES,
			days_until_due: 7,
		});
		await created("/invoice_line_items", {
			invoice_id: invoice.id,
			description: "Consulting",
			currency: Currency.KES,
			quantity: 1,
			unit_amount: KES_1_500,
		});
		return created<Invoice>(`/invoices/${invoice.id}/finalize`, {});
	};

	it("changing a field or adding a line on an OPEN invoice returns 409 INVOICE_NOT_DRAFT and the total stays KES 1,500", async () => {
		const open = await openInvoice();
		expect(open).toMatchObject({ status: "OPEN", total: KES_1_500 });

		const refusals = await Promise.all([
			app.request<ApiFailure>("POST", `/invoices/${open.id}`, {
				description: "rewritten after finalization",
			}),
			app.request<ApiFailure>("POST", `/invoices/${open.id}`, {
				collection_method: "CHARGE_AUTOMATICALLY",
			}),
			app.request<ApiFailure>("POST", "/invoice_line_items", {
				invoice_id: open.id,
				description: "Added after finalization",
				currency: Currency.KES,
				quantity: 1,
				unit_amount: 10_000,
			}),
		]);

		expect(
			refusals.map((result) => [result.status, result.json.error?.code]),
		).toEqual([
			[409, "INVOICE_NOT_DRAFT"],
			[409, "INVOICE_NOT_DRAFT"],
			[409, "INVOICE_NOT_DRAFT"],
		]);
		const after = await retrieve(open.id);
		expect(after).toMatchObject({
			status: "OPEN",
			number: open.number,
			subtotal: KES_1_500,
			total: KES_1_500,
			amount_due: KES_1_500,
			description: open.description,
		});
		expect(after.lines).toHaveLength(1);
	}, 120_000);

	it("changing or deleting an existing line on an OPEN invoice returns 409 INVOICE_NOT_DRAFT and the total stays KES 1,500", async () => {
		const open = await openInvoice();
		const lineId = open.lines[0]!.id;

		const edit = await app.request<ApiFailure>(
			"PUT",
			`/invoice_line_items/${lineId}`,
			{ quantity: 3 },
		);
		const removal = await app.request<ApiFailure>(
			"DELETE",
			`/invoice_line_items/${lineId}`,
		);

		expect([
			[edit.status, edit.json.error?.code],
			[removal.status, removal.json.error?.code],
		]).toEqual([
			[409, "INVOICE_NOT_DRAFT"],
			[409, "INVOICE_NOT_DRAFT"],
		]);
		expect(await retrieve(open.id)).toMatchObject({
			status: "OPEN",
			subtotal: KES_1_500,
			total: KES_1_500,
		});
	}, 120_000);

	it("voiding a PAID invoice is refused and its status and amounts stay the same", async () => {
		const clocks = app.clocks!;
		const product = await created<{ id: string }>("/products", {
			name: "Pro",
			type: Product.SERVICE,
		});
		const price = await created<{ id: string }>("/prices", {
			product_id: product.id,
			unit_amount: KES_1_500,
			currency: Currency.KES,
			type: Price.RECURRING,
			billing_interval: BillingInterval.MONTH,
			billing_interval_count: 1,
		});
		const clock = await clocks.clock(
			"paid invoice",
			new Date("2030-01-01T00:00:00Z"),
		);
		const customer = await clocks.customer(clock.id, "254708000771");
		const method = await created<{ id: string }>("/payment_methods", {
			customer_id: customer.id,
			phone_number: "+254708000771",
		});
		const subscription = await created<Subscription>("/subscriptions", {
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			payment_method_id: method.id,
		});
		const intents = await app.request<{ data: PaymentIntent[] }>(
			"GET",
			`/payment_intents?customer_id=${customer.id}&limit=100`,
		);
		await created(`/payment_intents/${intents.json.data[0]!.id}/confirm`, {});
		const [paid] = await clocks.waitFor(
			async () =>
				(
					await app.request<{ data: Invoice[] }>(
						"GET",
						`/invoices?subscription_id=${subscription.id}&limit=100`,
					)
				).json.data,
			(rows) => rows.length === 1 && rows[0]?.status === "PAID",
		);
		const before = await retrieve(paid!.id);
		expect(before).toMatchObject({
			status: "PAID",
			total: KES_1_500,
			amount_paid: KES_1_500,
			amount_due: 0,
		});

		const attempt = await app.request<ApiFailure>(
			"POST",
			`/invoices/${paid!.id}/void`,
			{},
		);

		expect(attempt.status).toBeGreaterThanOrEqual(400);
		expect(attempt.status).toBeLessThan(500);
		expect(await retrieve(paid!.id)).toEqual(before);
	}, 180_000);

	it("an invoice create request sent twice with the same key makes one invoice", async () => {
		const customer = await newCustomer();
		const key = crypto.randomUUID();
		const body = {
			customer_id: customer.id,
			collection_method: "SEND_INVOICE",
			currency: Currency.KES,
			days_until_due: 7,
		};

		const first = await app.request<Invoice>("POST", "/invoices", body, key);
		const second = await app.request<Invoice>("POST", "/invoices", body, key);

		const listed = await app.request<{ data: Invoice[] }>(
			"GET",
			`/invoices?customer_id=${customer.id}&limit=100`,
		);
		expect({
			statuses: [first.status, second.status],
			sameInvoice: second.json.id === first.json.id,
			invoices: listed.json.data.length,
		}).toEqual({ statuses: [201, 201], sameInvoice: true, invoices: 1 });
	}, 120_000);

	it("an invoice create request with a used key and a different body returns 422 IDEMPOTENCY_KEY_REUSE", async () => {
		const customer = await newCustomer();
		const key = crypto.randomUUID();
		const first = await app.request<Invoice>(
			"POST",
			"/invoices",
			{
				customer_id: customer.id,
				collection_method: "SEND_INVOICE",
				currency: Currency.KES,
				days_until_due: 7,
			},
			key,
		);
		const second = await app.request<ApiFailure>(
			"POST",
			"/invoices",
			{
				customer_id: customer.id,
				collection_method: "SEND_INVOICE",
				currency: Currency.KES,
				days_until_due: 14,
			},
			key,
		);

		const listed = await app.request<{ data: Invoice[] }>(
			"GET",
			`/invoices?customer_id=${customer.id}&limit=100`,
		);
		expect({
			statuses: [first.status, second.status],
			invoices: listed.json.data.length,
		}).toEqual({ statuses: [201, 422], invoices: 1 });
		expect(JSON.stringify(second.json)).toContain("IDEMPOTENCY_KEY_REUSE");
	}, 120_000);

	it("an invoice create key reused for another customer returns 422 IDEMPOTENCY_KEY_REUSE", async () => {
		const first = await newCustomer();
		const second = await newCustomer();
		const key = crypto.randomUUID();
		const body = {
			collection_method: "SEND_INVOICE",
			currency: Currency.KES,
			days_until_due: 7,
		};
		const created = await app.request<Invoice>(
			"POST",
			"/invoices",
			{ ...body, customer_id: first.id },
			key,
		);
		const reused = await app.request<ApiFailure>(
			"POST",
			"/invoices",
			{ ...body, customer_id: second.id },
			key,
		);

		const listed = await app.request<{ data: Invoice[] }>(
			"GET",
			`/invoices?customer_id=${second.id}&limit=100`,
		);
		expect({
			statuses: [created.status, reused.status],
			secondCustomerInvoices: listed.json.data.length,
		}).toEqual({ statuses: [201, 422], secondCustomerInvoices: 0 });
	}, 120_000);
});
