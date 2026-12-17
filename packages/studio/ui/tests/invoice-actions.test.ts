import { describe, expect, it } from "vitest";

import type { InvoiceStatus } from "../../src/lanes/domain/contract";
import {
	FINALIZE_NEEDS_LINES,
	invoiceActionsFor,
} from "../src/routes/invoices/actions";
import type { InvoiceActionOffer } from "../src/routes/invoices/actions";

const offered = (offers: InvoiceActionOffer[]) =>
	offers.map((offer) => offer.action);

describe("invoiceActionsFor", () => {
	it.each([0, 2])(
		"offers a draft with %i lines every authoring action",
		(lineCount) => {
			expect(offered(invoiceActionsFor("DRAFT", lineCount))).toEqual([
				"edit",
				"add_line",
				"finalize",
				"void",
			]);
		},
	);

	it("keeps finalize on an empty draft, disabled with its reason", () => {
		expect(
			invoiceActionsFor("DRAFT", 0).find(
				(offer) => offer.action === "finalize",
			),
		).toEqual({ action: "finalize", disabledReason: FINALIZE_NEEDS_LINES });
	});

	it("enables every draft action once the draft has a line", () => {
		expect(
			invoiceActionsFor("DRAFT", 1).map((offer) => offer.disabledReason),
		).toEqual([null, null, null, null]);
	});

	it.each([0, 3])(
		"offers an open invoice with %i lines only void and mark uncollectible",
		(lineCount) => {
			expect(invoiceActionsFor("OPEN", lineCount)).toEqual([
				{ action: "void", disabledReason: null },
				{ action: "mark_uncollectible", disabledReason: null },
			]);
		},
	);

	it.each([0, 2])(
		"offers an uncollectible invoice with %i lines only void",
		(lineCount) => {
			expect(invoiceActionsFor("UNCOLLECTIBLE", lineCount)).toEqual([
				{ action: "void", disabledReason: null },
			]);
		},
	);

	it.each<[InvoiceStatus, number]>([
		["PAID", 0],
		["PAID", 2],
		["VOID", 0],
		["VOID", 2],
	])("offers nothing on a %s invoice with %i lines", (status, lineCount) => {
		expect(invoiceActionsFor(status, lineCount)).toEqual([]);
	});
});
