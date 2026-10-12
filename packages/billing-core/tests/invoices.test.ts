import { describe, expect, it } from "vitest";

import {
	defaultInvoiceListLabels,
	invoiceHasQuantities,
	invoiceStatusLabel,
	invoiceViewLabel,
	isInvoicePayable,
} from "../src/invoices";

describe("invoices", () => {
	it("lets only open and overdue invoices be paid", () => {
		expect(isInvoicePayable("open")).toBe(true);
		expect(isInvoicePayable("overdue")).toBe(true);
		expect(isInvoicePayable("paid")).toBe(false);
		expect(isInvoicePayable("draft")).toBe(false);
		expect(isInvoicePayable("void")).toBe(false);
	});

	it("prefers custom status labels over defaults", () => {
		expect(invoiceStatusLabel("paid")).toBe("Paid");
		expect(invoiceStatusLabel("paid", { paid: "Settled" })).toBe("Settled");
		expect(invoiceStatusLabel("open", { paid: "Settled" })).toBe("Open");
	});

	it("names the view button after the invoice number", () => {
		expect(invoiceViewLabel(defaultInvoiceListLabels, "INV-7")).toBe(
			"View invoice INV-7",
		);
	});

	it("shows the quantity column when any line has one", () => {
		expect(invoiceHasQuantities([{ label: "Pro", amount: "$10" }])).toBe(false);
		expect(
			invoiceHasQuantities([
				{ label: "Pro", amount: "$10" },
				{ label: "Seats", quantity: 0, amount: "$0" },
			]),
		).toBe(true);
	});
});
