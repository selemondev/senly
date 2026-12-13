import { describe, expect, it } from "vitest";

import {
	creditNoteFormDirty,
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
