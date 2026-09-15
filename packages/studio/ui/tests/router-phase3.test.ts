import { describe, expect, it } from "vitest";

import { activeNavTo, NAV_GROUPS } from "../src/shell/nav";

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items);

const itemById = (id: string) => {
	const item = NAV_ITEMS.find((entry) => entry.id === id);
	if (item === undefined) throw new Error(`no nav item ${id}`);
	return item;
};

describe("phase 3 nav wiring", () => {
	it("gives every phase-3 page a real destination", () => {
		expect(itemById("payment-intents").to).toBe("/payment-intents");
		expect(itemById("transactions").to).toBe("/transactions");
		expect(itemById("events").to).toBe("/events");
		expect(itemById("webhooks").to).toBe("/webhooks");
		expect(itemById("logs").to).toBe("/logs");
	});

	// Receipts and payment methods have no Layer A page this phase, so they
	// resolve to the explorer table that already holds their rows.
	it("points the page-less resources at their explorer table", () => {
		expect(itemById("receipts").to).toBe("/database/payment_receipts");
		expect(itemById("payment-methods").to).toBe("/database/payment_methods");
	});

	// A wired row must not also carry the "not yet" chip: the two states are
	// mutually exclusive, and a lit row with a phase badge reads as broken.
	it("leaves no phase-3 chip behind", () => {
		for (const item of NAV_ITEMS) {
			expect(item.phase).not.toBe(3);
		}
	});
});

describe("activeNavTo over the phase 3 routes", () => {
	// A detail page lives under its list, so the list row stays lit while the
	// reader is inside a single record.
	it("lights the list row while a detail page is open", () => {
		expect(activeNavTo("/payment-intents/pi_40010000")).toBe(
			"/payment-intents",
		);
		expect(activeNavTo("/transactions/txn_40010000")).toBe("/transactions");
		expect(activeNavTo("/events/evt_40010000")).toBe("/events");
		expect(activeNavTo("/webhooks/we_40010000")).toBe("/webhooks");
	});

	it("keeps the logs row lit on its own page", () => {
		expect(activeNavTo("/logs")).toBe("/logs");
	});
});
