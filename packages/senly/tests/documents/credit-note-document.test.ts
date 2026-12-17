import {
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
} from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	layoutCreditNoteDocument,
	renderCreditNoteDocument,
} from "@/core/documents/credit-note-document";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
import { partialFake } from "@/test-support/partial-fake";

const invoice = partialFake<InvoiceResponse>({
	id: "in_01939f2e-8c1d-7a3b-9d4e-0123456789ab",
	number: "INV-000042",
	customer_name: "Amina Wanjiru",
	customer_email: "amina@example.test",
	customer_phone: "254712345678",
});

const creditNote = (overrides: Partial<CreditNoteResponse> = {}) =>
	partialFake<CreditNoteResponse>({
		id: "cn_01939f2e-8c1d-7a3b-9d4e-0123456789ef",
		number: "CN-000001",
		status: CreditNoteStatus.ISSUED,
		outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
		reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
		amount: 58_000,
		tax: 8_000,
		created_at: Date.parse("2026-11-13T09:00:00Z") / 1000,
		lines: [],
		memo: null,
		...overrides,
	});

const texts = (input: Parameters<typeof layoutCreditNoteDocument>[0]) =>
	layoutCreditNoteDocument(input)
		.pages.flat()
		.flatMap((op) => (op.kind === "text" ? [op.text] : []));

describe("credit note document", () => {
	test("titles the document with the credit note number and shows the amount, VAT and reason", () => {
		const input = {
			audience: "merchant" as const,
			seller: { name: "Acme" },
			creditNote: creditNote(),
			invoice,
			timeZone: "Africa/Nairobi",
		};

		expect(layoutCreditNoteDocument(input).title).toBe("Credit note CN-000001");
		expect(texts(input)).toEqual(
			expect.arrayContaining([
				"CN-000001",
				"INV-000042",
				"Product unsatisfactory",
				"KES 580.00 credited",
				"KES 80.00",
				"Added to the customer balance",
			]),
		);
	});

	test("lists a credited line by its description and a whole-amount credit against the invoice", () => {
		const base = {
			audience: "merchant" as const,
			seller: { name: "Acme" },
			invoice,
			timeZone: "Africa/Nairobi",
		};

		expect(
			texts({
				...base,
				creditNote: creditNote({
					lines: [
						{
							invoice_item_id: "ii_1",
							description: "Pro plan, November",
							amount: 58_000,
							tax: 8_000,
						},
					],
				}),
			}),
		).toContain("Pro plan, November");
		expect(texts({ ...base, creditNote: creditNote() })).toContain(
			"Credit against invoice INV-000042",
		);
	});

	test("shows the customer's email to the merchant and a masked phone to the customer", () => {
		const base = {
			seller: { name: "Acme" },
			creditNote: creditNote(),
			invoice,
			timeZone: "Africa/Nairobi",
		};

		expect(texts({ ...base, audience: "merchant" })).toContain(
			"amina@example.test",
		);
		const customerView = texts({ ...base, audience: "customer" });
		expect(customerView).not.toContain("amina@example.test");
		expect(customerView).not.toContain("254712345678");
	});

	test("renders bytes that start as a PDF", () => {
		const pdf = renderCreditNoteDocument({
			audience: "merchant",
			seller: { name: "Acme" },
			creditNote: creditNote({ memo: "Refund for the November plan" }),
			invoice,
			timeZone: "Africa/Nairobi",
		});

		expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
	});

	test("formats credit note amounts in the credit note currency", () => {
		const usdTexts = texts({
			audience: "merchant",
			seller: { name: "Acme" },
			creditNote: creditNote({ currency: "USD" }),
			invoice: partialFake<InvoiceResponse>({ ...invoice, currency: "USD" }),
			timeZone: "Africa/Nairobi",
		});

		expect(usdTexts).toEqual(
			expect.arrayContaining(["USD 580.00 credited", "USD 80.00"]),
		);
		expect(usdTexts.some((row) => row.includes("KES"))).toBe(false);
	});
});
