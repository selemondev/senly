import { describe, expect, test } from "vitest";

import { layoutInvoiceDocument } from "@/core/documents/invoice-document";
import type { InvoiceResponse } from "@/core/schemas";
import { partialFake } from "@/test-support/partial-fake";

const unix = (iso: string) => Date.parse(iso) / 1000;

const invoice = partialFake<InvoiceResponse>({
	id: "in_01939f2e-8c1d-7a3b-9d4e-0123456789ab",
	number: "INV-000042",
	status: "OPEN",
	customer_name: "Amina Wanjiru",
	customer_email: "amina@example.test",
	customer_phone: "254712345678",
	description: null,
	created_at: unix("2026-11-01T10:00:00Z"),
	finalized_at: unix("2026-11-01T10:00:00Z"),
	due_date: unix("2026-11-14T04:30:00Z"),
	paid_at: null,
	subtotal: 100_000,
	discount: 0,
	tax: 0,
	total: 100_000,
	balance_applied: 0,
	amount_paid: 0,
	amount_due: 100_000,
	lines: [
		{
			description: "Pro plan",
			quantity: 1,
			unit_amount: 100_000,
			amount: 100_000,
			period: {
				start: unix("2026-11-14T04:30:00Z"),
				end: unix("2026-12-14T04:30:00Z"),
			},
		},
	],
});

const texts = (timeZone: string) =>
	layoutInvoiceDocument({
		kind: "invoice",
		seller: { name: "Acme" },
		invoice,
		payments: [],
		timeZone,
	})
		.pages.flat()
		.flatMap((op) => (op.kind === "text" ? [op.text] : []));

describe("invoice document dates", () => {
	test("prints the due date and line period in the given billing zone", () => {
		const newYork = texts("America/New_York");

		expect(newYork).toContain("13 Nov 2026");
		expect(newYork).toContain("13 Nov 2026 \u2013 13 Dec 2026");
		expect(newYork.some((row) => row.includes("14 Nov 2026"))).toBe(false);
	});

	test("prints the next day for the same due date in Nairobi", () => {
		const nairobi = texts("Africa/Nairobi");

		expect(nairobi).toContain("14 Nov 2026");
		expect(nairobi.some((row) => row.includes("13 Nov 2026"))).toBe(false);
	});

	test("formats invoice amounts in the invoice currency", () => {
		const usd = layoutInvoiceDocument({
			kind: "invoice",
			seller: { name: "Acme" },
			invoice: partialFake<InvoiceResponse>({ ...invoice, currency: "USD" }),
			payments: [],
			timeZone: "Africa/Nairobi",
		})
			.pages.flat()
			.flatMap((op) => (op.kind === "text" ? [op.text] : []));

		expect(usd).toContain("USD 1,000.00");
		expect(usd.some((row) => row.includes("KES"))).toBe(false);
	});
});
