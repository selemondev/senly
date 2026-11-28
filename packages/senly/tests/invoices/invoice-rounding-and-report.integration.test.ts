import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { formatInvoiceNumber } from "@/core/invoices/invoice-number";
import * as simulatorFetch from "@/core/providers/daraja/simulator/fetch";

import {
	billingAppUnavailable,
	startBillingApp,
	type BillingApp,
} from "../discounts/billing-app";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json | undefined };

type InvoiceLine = {
	description: string;
	amount: number;
	tax_amount: number;
};
type Invoice = {
	id: string;
	status: string;
	subtotal: number;
	tax: number;
	total: number;
	amount_due: number;
	lines: InvoiceLine[];
};
type Subscription = { id: string };
type PaymentIntent = { id: string; amount: number };
type RevenuePeriod = {
	period_start: number;
	period_end: number;
	invoiced: number;
	voided: number;
	credit_notes: number;
	net_invoiced: number;
};

const unix = (iso: string) => Date.parse(iso) / 1000;
const unavailable = billingAppUnavailable();
const realCreateSimulatorFetch = simulatorFetch.createSimulatorFetch;
const describeLive = unavailable === null ? describe : describe.skip;

describeLive(
	"whole-shilling rounding and the invoiced report (PostgreSQL)",
	() => {
		let app: BillingApp;
		let seq = 0;
		const stkAmounts: number[] = [];
		const spy = vi.spyOn(simulatorFetch, "createSimulatorFetch");

		beforeAll(async () => {
			spy.mockImplementation((deps) => {
				const inner = realCreateSimulatorFetch(deps);
				const forward = inner as unknown as (
					path: string,
					init?: { body?: string },
				) => Promise<unknown>;
				const recording = async (path: string, init?: { body?: string }) => {
					if (path === "/mpesa/stkpush/v1/processrequest") {
						const payload = JSON.parse(init?.body ?? "{}") as {
							Amount: number;
						};
						stkAmounts.push(payload.Amount);
					}
					return forward(path, init);
				};
				return recording as unknown as typeof inner;
			});
			app = await startBillingApp("pg");
		}, 300_000);

		afterAll(async () => {
			await app?.teardown();
			spy.mockRestore();
		}, 120_000);

		const clocks = () => app.clocks!;

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const monthlyPrice = async (amount: number, tax?: number) => {
			seq += 1;
			const product = await created<{ id: string }>("/products", {
				name: `Plan ${seq}-${crypto.randomUUID().slice(0, 6)}`,
				type: Product.SERVICE,
				...(tax === undefined ? {} : { tax }),
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const customerWithMethod = async (at: string) => {
			seq += 1;
			const phone = `254708${String(200_000 + seq).slice(-6)}`;
			const clock = await clocks().clock(`rounding ${seq}`, new Date(at));
			const customer = await clocks().customer(clock.id, phone);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			return { clock, customer, method };
		};

		const invoicesOf = async (subscriptionId: string) =>
			(
				await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${subscriptionId}&limit=100`,
				)
			).json.data;

		const lineTotals = async (invoiceId: string) =>
			(
				await app.rows<{
					description: string;
					amount: number;
					tax_amount: number;
				}>(
					"select description, amount, tax_amount from invoice_line_items where invoice_id = ? order by description",
					[stripPrefix(invoiceId)],
				)
			).map((line) => [line.description, line.amount, line.tax_amount]);

		const sumOfTax = (lines: (string | number)[][]) =>
			lines.reduce((sum, line) => sum + Number(line[2]), 0);

		const intentsOf = async (customerId: string) =>
			(
				await app.request<{ data: PaymentIntent[] }>(
					"GET",
					`/payment_intents?customer_id=${customerId}&limit=100`,
				)
			).json.data;

		const subscribe = async (
			customerId: string,
			methodId: string,
			priceId: string,
		) => {
			const stkBefore = stkAmounts.length;
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				payment_method_id: methodId,
			});
			const [invoice] = await clocks().waitFor(
				() => invoicesOf(subscription.id),
				(rows) => rows.length === 1 && rows[0]?.status !== "DRAFT",
			);
			return { subscription, invoice: invoice!, stkBefore };
		};

		it("a subscription invoice with KES 0.49 due finalizes as PAID with a rounding line of KES -0.49 and sends no prompt, and one with KES 0.99 due prompts for KES 1 with a rounding line of KES 0.01", async () => {
			const low = await customerWithMethod("2030-01-01T00:00:00Z");
			const lowPrice = await monthlyPrice(49);

			const paid = await subscribe(low.customer.id, low.method.id, lowPrice.id);

			expect(paid.invoice).toMatchObject({
				status: "PAID",
				subtotal: 0,
				tax: 0,
				total: 0,
				amount_due: 0,
			});
			expect(paid.invoice.lines).toHaveLength(2);
			expect(paid.invoice.lines).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ description: "Rounding", amount: -49 }),
					expect.objectContaining({ amount: 49 }),
				]),
			);
			expect(await intentsOf(low.customer.id)).toEqual([]);
			expect(stkAmounts.slice(paid.stkBefore)).toEqual([]);

			const high = await customerWithMethod("2030-01-01T00:00:00Z");
			const highPrice = await monthlyPrice(99);
			const prompted = await subscribe(
				high.customer.id,
				high.method.id,
				highPrice.id,
			);
			const [intent] = await intentsOf(high.customer.id);
			await created(`/payment_intents/${intent!.id}/confirm`, {});
			await clocks().waitFor(
				async () => stkAmounts.slice(prompted.stkBefore),
				(amounts) => amounts.length > 0,
			);

			expect(prompted.invoice).toMatchObject({ total: 100, amount_due: 100 });
			expect(prompted.invoice.lines).toHaveLength(2);
			expect(prompted.invoice.lines).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ description: "Rounding", amount: 1 }),
					expect.objectContaining({ amount: 99 }),
				]),
			);
			expect(intent).toMatchObject({ amount: 100 });
			expect(stkAmounts.slice(prompted.stkBefore)).toEqual([1]);
		}, 180_000);

		it("an invoice of zero finalizes as PAID, takes the next number in the sequence and sends no prompt", async () => {
			const { customer, method } = await customerWithMethod(
				"2030-01-01T00:00:00Z",
			);
			const [sequence] = await app.rows<{ last_value: number | string }>(
				"select s.last_value from sequences s where s.scope = 'invoice_number' and s.key = ?",
				["INV-"],
			);
			const stkBefore = stkAmounts.length;
			const invoice = await created<Invoice>("/invoices", {
				customer_id: customer.id,
				collection_method: "CHARGE_AUTOMATICALLY",
				currency: Currency.KES,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				description: "Free month",
				currency: Currency.KES,
				quantity: 1,
				unit_amount: 0,
			});

			const finalized = await app.request<Invoice & { number: string }>(
				"POST",
				`/invoices/${invoice.id}/finalize`,
				{},
			);

			expect(finalized.status, JSON.stringify(finalized.json)).toBe(200);
			expect(finalized.json).toMatchObject({
				status: "PAID",
				total: 0,
				amount_due: 0,
				number: formatInvoiceNumber("INV-", Number(sequence?.last_value) + 1),
			});
			expect(await intentsOf(customer.id)).toEqual([]);
			expect(stkAmounts.slice(stkBefore)).toEqual([]);
		}, 180_000);

		it("an invoice whose net amount is smaller than its rounding remainder finalizes without an error and its tax is never negative", async () => {
			const { customer, method } = await customerWithMethod(
				"2030-01-01T00:00:00Z",
			);
			const price = await monthlyPrice(50, 16);

			const { subscription, invoice } = await subscribe(
				customer.id,
				method.id,
				price.id,
			);

			expect(invoice.tax).toBeGreaterThanOrEqual(0);
			expect(invoice.subtotal).toBeGreaterThanOrEqual(0);
			expect(invoice.total).toBeGreaterThanOrEqual(0);
			expect(sumOfTax(await lineTotals(invoice.id))).toBe(invoice.tax);

			const manual = await created<Invoice>("/invoices", {
				customer_id: customer.id,
				subscription_id: subscription.id,
				collection_method: "CHARGE_AUTOMATICALLY",
				currency: Currency.KES,
			});
			await created("/invoice_line_items", {
				invoice_id: manual.id,
				price_id: price.id,
				description: "Extra seat",
				currency: Currency.KES,
				quantity: 1,
				unit_amount: 50,
			});
			const finalized = await app.request<Invoice>(
				"POST",
				`/invoices/${manual.id}/finalize`,
				{},
			);

			expect(finalized.status, JSON.stringify(finalized.json)).toBe(200);
			expect(finalized.json.tax).toBeGreaterThanOrEqual(0);
			expect(finalized.json.subtotal).toBeGreaterThanOrEqual(0);
			expect(finalized.json.total).toBeGreaterThanOrEqual(0);
			expect(sumOfTax(await lineTotals(manual.id))).toBe(finalized.json.tax);
		}, 180_000);

		const finalizeJanuaryInvoice = async (year: number, phone: string) => {
			const clock = await clocks().clock(
				`invoiced report ${year}`,
				new Date(`${year}-01-10T00:00:00Z`),
			);
			const customer = await clocks().customer(clock.id, phone);
			const product = await created<{ id: string }>("/products", {
				name: `Consulting ${year}`,
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 150_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const invoice = await created<Invoice>("/invoices", {
				customer_id: customer.id,
				collection_method: "SEND_INVOICE",
				currency: Currency.KES,
				days_until_due: 30,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				price_id: price.id,
				description: "Consulting",
				currency: Currency.KES,
				quantity: 1,
				unit_amount: 150_000,
			});
			const finalized = await created<Invoice>(
				`/invoices/${invoice.id}/finalize`,
				{},
			);
			expect(finalized).toMatchObject({ status: "OPEN", total: 174_000 });
			return { clock, invoice };
		};

		const monthOf = async (year: number, month: "01" | "02") => {
			const report = await app.request<{ data: RevenuePeriod[] }>(
				"GET",
				`/reports/revenue?start=${unix(`${year}-01-01T00:00:00Z`)}&end=${unix(`${year}-03-01T00:00:00Z`)}&interval=month`,
			);
			expect(report.status, JSON.stringify(report.json)).toBe(200);
			const at = unix(`${year}-${month}-10T00:00:00Z`);
			return report.json.data.find(
				(period) => period.period_start <= at && at < period.period_end,
			);
		};

		const voidInFebruary = async (
			year: number,
			clockId: string,
			invoiceId: string,
		) => {
			await clocks().advance(clockId, new Date(`${year}-02-10T00:00:00Z`));
			const voided = await app.request<Invoice>(
				"POST",
				`/invoices/${invoiceId}/void`,
				{},
			);
			expect(voided.status, JSON.stringify(voided.json)).toBe(200);
			expect(voided.json.status).toBe("VOID");
		};

		it("a KES 1,740 invoice finalized in January and voided in February still counts in the January invoiced total", async () => {
			const { clock, invoice } = await finalizeJanuaryInvoice(
				2031,
				"254708000881",
			);
			expect((await monthOf(2031, "01"))?.invoiced).toBe(174_000);

			await voidInFebruary(2031, clock.id, invoice.id);

			expect(await monthOf(2031, "01")).toMatchObject({
				invoiced: 174_000,
				voided: 0,
			});
			expect(await monthOf(2031, "02")).toMatchObject({
				invoiced: 0,
				voided: 174_000,
			});
		}, 180_000);

		it("a KES 870 credit note in January and a void in February net the invoice to zero across both months", async () => {
			const { clock, invoice } = await finalizeJanuaryInvoice(
				2032,
				"254708000882",
			);
			await created("/credit_notes", {
				invoice_id: invoice.id,
				amount: 87_000,
				outcome: "REDUCE_AMOUNT_DUE",
			});

			await voidInFebruary(2032, clock.id, invoice.id);

			const january = await monthOf(2032, "01");
			const february = await monthOf(2032, "02");
			expect(january).toMatchObject({
				invoiced: 174_000,
				credit_notes: 87_000,
				voided: 0,
				net_invoiced: 87_000,
			});
			expect(february).toMatchObject({
				invoiced: 0,
				credit_notes: 0,
				voided: 87_000,
				net_invoiced: -87_000,
			});
			expect(january!.net_invoiced + february!.net_invoiced).toBe(0);
		}, 180_000);
	},
);
