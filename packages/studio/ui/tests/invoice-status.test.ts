import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	invoiceBadge,
	InvoiceStatusBadge,
} from "../src/routes/invoices/detail";

const NOW = new Date("2026-10-01T12:00:00.000Z");

describe("invoiceBadge", () => {
	it("calls an open invoice past its due date Past due, in the warning tone", () => {
		expect(invoiceBadge("OPEN", "2026-09-30T00:00:00.000Z", NOW)).toEqual({
			label: "Past due",
			tone: "warning",
		});
	});
	it("keeps an open invoice that is not yet due, and every other status, as stored", () => {
		expect(invoiceBadge("OPEN", "2026-10-30T00:00:00.000Z", NOW)).toEqual({
			label: "Open",
			tone: "info",
		});
		expect(invoiceBadge("OPEN", null, NOW)).toEqual({
			label: "Open",
			tone: "info",
		});
		expect(invoiceBadge("PAID", "2026-09-30T00:00:00.000Z", NOW)).toEqual({
			label: "Paid",
			tone: "positive",
		});
	});
});

describe("InvoiceStatusBadge", () => {
	it.each([
		["PAID", "positive", "Paid"],
		["OPEN", "info", "Open"],
		["DRAFT", "neutral", "Draft"],
		["UNCOLLECTIBLE", "negative", "Uncollectible"],
	] as const)("shows %s in a labeled %s badge", (status, tone, label) => {
		const markup = renderToStaticMarkup(
			createElement(InvoiceStatusBadge, { status, dueDate: null }),
		);
		expect(markup).toContain(`data-tone="${tone}"`);
		expect(markup).toContain(`>${label}</span>`);
	});
});
