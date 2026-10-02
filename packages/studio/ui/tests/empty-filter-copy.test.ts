import { describe, expect, it } from "vitest";

import { emptyFilterCopy } from "../src/lib/empty-filter-copy";

describe("emptyFilterCopy", () => {
	it("has no filtered copy when nothing filters the list", () => {
		expect(emptyFilterCopy("customers", [])).toBeNull();
	});

	it("quotes the reader's own term in the title and the body", () => {
		expect(
			emptyFilterCopy("customers", [
				{ kind: "term", label: "search", value: "zzzqqq" },
			]),
		).toEqual({
			title: "No customers match “zzzqqq”",
			body: "Filtered by search “zzzqqq”.",
			action: "Clear filters",
		});
	});

	it("names every filter by its display value", () => {
		expect(
			emptyFilterCopy("payment intents", [
				{ kind: "value", label: "status", value: "Failed" },
				{ kind: "value", label: "customer", value: "Ruth Achieng" },
			]),
		).toEqual({
			title: "No payment intents match these filters",
			body: "Filtered by status Failed and customer Ruth Achieng.",
			action: "Clear filters",
		});
	});

	it("lists three filters with a serial comma and leads with the term", () => {
		const copy = emptyFilterCopy("invoices", [
			{ kind: "value", label: "status", value: "Void" },
			{ kind: "term", label: "number", value: "INV-9999" },
			{ kind: "value", label: "customer", value: "James Daniels" },
		]);
		expect(copy?.title).toBe("No invoices match “INV-9999”");
		expect(copy?.body).toBe(
			"Filtered by status Void, number “INV-9999”, and customer James Daniels.",
		);
	});
});
