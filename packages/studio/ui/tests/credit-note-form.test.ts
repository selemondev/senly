import { describe, expect, it } from "vitest";

import type { CreditNoteListRow } from "../../src/lanes/domain/contract";
import { invoiceCredits } from "../src/lib/invoice-credits";
import {
	creditNoteFormDirty,
	creditLeft,
	creditableLines,
	emptyCreditNoteForm,
	validateCreditNote,
} from "../src/routes/credit-notes/form";

describe("credit note drafts", () => {
	it("protects unsaved choices before an amount is entered", () => {
		const draft = emptyCreditNoteForm("REFUND");
		expect(creditNoteFormDirty(draft, "REFUND")).toBe(false);
		expect(
			creditNoteFormDirty({ ...draft, reason: "DUPLICATE" }, "REFUND"),
		).toBe(true);
		expect(creditNoteFormDirty({ ...draft, mode: "lines" }, "REFUND")).toBe(
			true,
		);
		expect(
			creditNoteFormDirty({ ...draft, outcome: "CUSTOMER_BALANCE" }, "REFUND"),
		).toBe(true);
	});

	it("credits a four-decimal amount up to the invoice balance", () => {
		const draft = { ...emptyCreditNoteForm("REFUND"), amount: "1.0001" };
		const context = { left: 10_001, currency: "CLF", lines: [] };
		expect(validateCreditNote(draft, context)).toMatchObject({
			state: "ready",
			input: { amount: 10_001 },
		});
		expect(
			validateCreditNote({ ...draft, amount: "1.0002" }, context),
		).toMatchObject({
			state: "invalid",
			errors: { amount: expect.stringContaining("1.0001") },
		});
	});

	it("credits whole yen per line without exceeding the invoice balance", () => {
		const draft = {
			...emptyCreditNoteForm("REFUND"),
			mode: "lines" as const,
			lines: { il_1: "10", il_2: "1" },
		};
		const context = {
			left: 11,
			currency: "JPY",
			lines: [
				{ id: "il_1", description: "Hardware", remaining: 10 },
				{ id: "il_2", description: "Delivery", remaining: 1 },
			],
		};
		expect(validateCreditNote(draft, context)).toMatchObject({
			state: "ready",
			input: {
				lines: [
					{ invoiceLineId: "il_1", amount: 10 },
					{ invoiceLineId: "il_2", amount: 1 },
				],
			},
		});
		expect(validateCreditNote(draft, { ...context, left: 10 })).toMatchObject({
			state: "invalid",
			errors: { linesTotal: expect.any(String) },
		});
	});

	it("omits a disabled line that became fully credited after editing", () => {
		const verdict = validateCreditNote(
			{
				...emptyCreditNoteForm("REFUND"),
				mode: "lines",
				lines: { il_1: "25", il_2: "10" },
			},
			{
				left: 1000,
				currency: "KES",
				lines: [
					{ id: "il_1", description: "Hardware", remaining: 0 },
					{ id: "il_2", description: "Delivery", remaining: 1000 },
				],
			},
		);
		expect(verdict).toMatchObject({
			state: "ready",
			input: { lines: [{ invoiceLineId: "il_2", amount: 1000 }] },
		});
	});
});

describe("credit limits across pages", () => {
	const invoice = {
		id: "invoice",
		currency: "JPY",
		status: "PAID" as const,
		total: 1000,
		amountPaid: 1000,
		amountDue: 0,
	};
	const line = {
		id: "line",
		description: "Plan",
		amount: 1000,
		quantity: 1,
		unitAmount: 1000,
		taxAmount: 0,
		discountAmount: 0,
		priceId: null,
		periodStart: null,
		periodEnd: null,
	};
	const note = (id: string, amount: number): CreditNoteListRow => ({
		id,
		number: id,
		status: "ISSUED",
		outcome: "REFUND",
		reason: "OTHER",
		amount,
		tax: 0,
		currency: invoice.currency,
		invoiceId: invoice.id,
		invoiceNumber: null,
		customerId: "customer",
		customerName: null,
		refundId: null,
		refund: null,
		voidedAt: null,
		createdAt: "2026-12-01",
		lines: [
			{ invoiceLineId: line.id, description: line.description, amount, tax: 0 },
		],
	});

	it("includes a line credit beyond page one in both limits", async () => {
		const signal = new AbortController().signal;
		const notes = await invoiceCredits(
			{
				async listCreditNotes(query, received) {
					expect(received).toBe(signal);
					expect(query.invoice).toBe(invoice.id);
					return query.startingAfter === "second"
						? { data: [note("first", 350)], hasMore: false }
						: { data: [note("second", 250)], hasMore: true };
				},
			},
			invoice,
			signal,
		);
		expect(creditableLines([line], notes)[0]?.remaining).toBe(400);
		expect(creditLeft(invoice, notes)).toBe(400);
	});

	it("refuses a stalled cursor or a note outside the invoice currency", async () => {
		for (const page of [
			{ data: [], hasMore: true },
			{ data: [note("same", 20)], hasMore: true },
			{ data: [{ ...note("other", 20), currency: "USD" }], hasMore: false },
			{ data: [{ ...note("other", 20), invoiceId: "other" }], hasMore: false },
		]) {
			await expect(
				invoiceCredits(
					{ listCreditNotes: async () => page },
					invoice,
					new AbortController().signal,
				),
			).rejects.toThrow();
		}
	});
});
