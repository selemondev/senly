import { describe, expect, it } from "vitest";

import { invoiceBadge } from "../src/routes/invoices/detail";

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
			tone: "neutral",
		});
		expect(invoiceBadge("OPEN", null, NOW)).toEqual({
			label: "Open",
			tone: "neutral",
		});
		expect(invoiceBadge("PAID", "2026-09-30T00:00:00.000Z", NOW)).toEqual({
			label: "Paid",
			tone: "positive",
		});
	});
});
