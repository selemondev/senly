import {
	CollectionMethod,
	CreditNoteOutcome,
	Currency,
	InvoiceStatus,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PRO_AMOUNT = 150_000;
const PRO_TOTAL = 174_000;

type Period = {
	payments_collected: number;
	refunded: number;
	net_revenue: number;
	vat_collected: number;
	invoiced: number;
	credit_notes: number;
	net_invoiced: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	payment_intent_id: string | null;
};
type Refund = { id: string; status: string; amount: number };

describe.skipIf(skip !== null)(
	"the revenue report after a full refund credit note (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let figures: Period;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			app = await createTestClockApp();
			const clock = await app.clock("revenue report");
			const customer = await app.customer(clock.id, "+254709100001");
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
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Pro",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: PRO_AMOUNT,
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
				unit_amount: PRO_AMOUNT,
				currency: Currency.KES,
			});
			await app.request("POST", `/invoices/${draft.json.id}/finalize`, {
				auto_advance: false,
			});
			const paying = await app.request(
				"POST",
				`/invoices/${draft.json.id}/pay`,
				{
					payment_method_id: method.json.id,
				},
			);
			expect(paying.status, JSON.stringify(paying.json)).toBe(200);
			const paid = await app.waitFor(
				async () =>
					(await app.request<Invoice>("GET", `/invoices/${draft.json.id}`))
						.json,
				(row) => row.status === InvoiceStatus.PAID,
			);
			expect(paid).toMatchObject({
				total: PRO_TOTAL,
				amount_paid: PRO_TOTAL,
			});
			await app.waitFor(
				async () =>
					(
						await app.request<{
							latest_attempt: { payment_line: { text: string } | null } | null;
						}>("GET", `/payment_intents/${paid.payment_intent_id}`)
					).json,
				(intent) =>
					/^M-PESA \S+$/.test(intent.latest_attempt?.payment_line?.text ?? ""),
			);

			const note = await app.request<{ refund_id: string | null }>(
				"POST",
				"/credit_notes",
				{
					invoice_id: paid.id,
					amount: PRO_TOTAL,
					outcome: CreditNoteOutcome.REFUND,
				},
			);
			expect(note.status, JSON.stringify(note.json)).toBe(201);
			const processed = await app.request(
				"POST",
				`/refunds/${note.json.refund_id}/process`,
				{},
			);
			expect(processed.status, JSON.stringify(processed.json)).toBeLessThan(
				300,
			);
			const settled = await app.waitFor(
				async () =>
					(await app.request<Refund>("GET", `/refunds/${note.json.refund_id}`))
						.json,
				(row) => row.status === "SUCCEEDED" || row.status === "FAILED",
			);
			expect(settled).toMatchObject({ status: "SUCCEEDED", amount: PRO_TOTAL });

			const start = Date.UTC(2026, 0, 1) / 1000;
			const end = Date.UTC(2031, 0, 1) / 1000;
			const report = await app.request<{ data: Period[] }>(
				"GET",
				`/reports/revenue?start=${start}&end=${end}&interval=month`,
			);
			expect(report.status, JSON.stringify(report.json)).toBe(200);
			figures = report.json.data.reduce<Period>(
				(sum, period) => ({
					payments_collected:
						sum.payments_collected + period.payments_collected,
					refunded: sum.refunded + period.refunded,
					net_revenue: sum.net_revenue + period.net_revenue,
					vat_collected: sum.vat_collected + period.vat_collected,
					invoiced: sum.invoiced + period.invoiced,
					credit_notes: sum.credit_notes + (period.credit_notes ?? 0),
					net_invoiced: sum.net_invoiced + (period.net_invoiced ?? 0),
				}),
				{
					payments_collected: 0,
					refunded: 0,
					net_revenue: 0,
					vat_collected: 0,
					invoiced: 0,
					credit_notes: 0,
					net_invoiced: 0,
				},
			);
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await app?.teardown();
		}, 120_000);

		it("shows KES 1,740 collected, KES 1,740 refunded, net revenue of 0, VAT of 0 and KES 1,740 invoiced", () => {
			expect(figures).toMatchObject({
				payments_collected: PRO_TOTAL,
				refunded: PRO_TOTAL,
				net_revenue: 0,
				vat_collected: 0,
				invoiced: PRO_TOTAL,
			});
		});

		it("shows KES 1,740 of credit notes and KES 0 net invoiced", () => {
			expect(figures.credit_notes).toBe(PRO_TOTAL);
			expect(figures.net_invoiced).toBe(0);
		});
	},
);
