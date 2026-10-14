import { describe, expect, it } from "vitest";

import { activeNavTo, NAV_GROUPS, routableNavItems } from "../src/shell/nav";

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
		expect(itemById("receipts").to).toBe("/receipts");
		expect(itemById("payment-methods").to).toBe("/payment-methods");
		expect(itemById("events").to).toBe("/events");
		expect(itemById("webhooks").to).toBe("/webhooks");
		expect(itemById("logs").to).toBe("/logs");
	});

	// A lit row with a phase chip reads as broken.
	it("leaves no phase-3 chip behind", () => {
		for (const item of NAV_ITEMS) {
			expect(item.phase).not.toBe(3);
		}
	});
});

describe("activeNavTo over the phase 3 routes", () => {
	// A detail page lives under its list, so the list row stays lit.
	it("lights the list row while a detail page is open", () => {
		expect(activeNavTo("/payment-intents/pi_40010000")).toBe(
			"/payment-intents",
		);
		expect(activeNavTo("/transactions/txn_40010000")).toBe("/transactions");
		expect(activeNavTo("/receipts")).toBe("/receipts");
		expect(activeNavTo("/receipts/0199a0a0-1b2c-7d3e-8f4a-5b6c7d8e9f00")).toBe(
			"/receipts",
		);
		expect(activeNavTo("/payment-methods")).toBe("/payment-methods");
		expect(
			activeNavTo("/payment-methods/pm_40081b2c-9d3e-4f5a-8b6c-7d8e9f0a0045"),
		).toBe("/payment-methods");
		expect(activeNavTo("/events/evt_40010000")).toBe("/events");
		expect(activeNavTo("/webhooks/we_40010000")).toBe("/webhooks");
	});

	it("keeps the logs row lit on its own page", () => {
		expect(activeNavTo("/logs")).toBe("/logs");
	});
});

describe("phase 4 products wiring", () => {
	// A lit row with a chip reads as broken; a chip with a `to` reads as unreachable.
	it("makes the Products item a live link", () => {
		const products = itemById("products");
		expect(products.to).toBe("/products");
		expect(products.phase).toBeUndefined();
		expect(routableNavItems()).toContain(products);
	});

	it("lights the Products row while a product is open", () => {
		expect(activeNavTo("/products")).toBe("/products");
		expect(activeNavTo("/products/prod_40010000")).toBe("/products");
	});
});

describe("phase 4 prices wiring", () => {
	it("makes the Prices item a live link", () => {
		const prices = itemById("prices");
		expect(prices.to).toBe("/prices");
		expect(prices.phase).toBeUndefined();
		expect(routableNavItems()).toContain(prices);
	});

	it("lights the Prices row while a price is open", () => {
		expect(activeNavTo("/prices")).toBe("/prices");
		expect(activeNavTo("/prices/price_40010000")).toBe("/prices");
	});
});

describe("phase 4 discounts wiring", () => {
	it("makes the Discounts item a live link", () => {
		const discounts = itemById("discounts");
		expect(discounts.to).toBe("/discounts");
		expect(discounts.phase).toBeUndefined();
		expect(routableNavItems()).toContain(discounts);
	});

	it("lights the Discounts row while a discount is open", () => {
		expect(activeNavTo("/discounts")).toBe("/discounts");
		expect(activeNavTo("/discounts/di_40010000")).toBe("/discounts");
	});

	it("leaves no phase-4 chip behind", () => {
		for (const item of NAV_ITEMS) {
			expect(item.phase).not.toBe(4);
		}
	});
});

describe("phase 5 invoices wiring", () => {
	it("makes the Invoices item a live link", () => {
		const invoices = itemById("invoices");
		expect(invoices.to).toBe("/invoices");
		expect(invoices.phase).toBeUndefined();
		expect(routableNavItems()).toContain(invoices);
	});

	it("lights the Invoices row while an invoice is open", () => {
		expect(activeNavTo("/invoices")).toBe("/invoices");
		expect(activeNavTo("/invoices/in_40060000")).toBe("/invoices");
	});
});

describe("phase 5 subscriptions wiring", () => {
	it("makes the Subscriptions item a live link", () => {
		const subscriptions = itemById("subscriptions");
		expect(subscriptions.to).toBe("/subscriptions");
		expect(subscriptions.phase).toBeUndefined();
		expect(routableNavItems()).toContain(subscriptions);
	});

	it("lights the Subscriptions row while a subscription is open", () => {
		expect(activeNavTo("/subscriptions")).toBe("/subscriptions");
		expect(activeNavTo("/subscriptions/sub_40050000")).toBe("/subscriptions");
	});
});

describe("phase 5 checkout wiring", () => {
	it("makes the Checkout item a live link on G then O", () => {
		const checkout = itemById("checkout");
		expect([checkout.to, checkout.goKey, checkout.phase]).toEqual([
			"/checkout-sessions",
			"O",
			undefined,
		]);
		expect(routableNavItems()).toContain(checkout);
	});

	it("lights the Checkout row while a session is open", () => {
		expect(activeNavTo("/checkout-sessions/cs_40090000")).toBe(
			"/checkout-sessions",
		);
	});
});

describe("phase 5 usage wiring", () => {
	it("makes the Usage item a live link on G then U", () => {
		const usage = itemById("usage");
		expect([usage.to, usage.goKey, usage.phase]).toEqual([
			"/meters",
			"U",
			undefined,
		]);
		expect(routableNavItems()).toContain(usage);
	});

	it("lights the Usage row on a meter and on the Events tab", () => {
		expect(activeNavTo("/meters/mtr_400d0000")).toBe("/meters");
		expect(activeNavTo("/usage-events")).toBe("/meters");
		expect(activeNavTo("/events")).toBe("/events");
	});
});

describe("jobs wiring", () => {
	it("makes the Jobs item a live link on G then J", () => {
		const jobs = itemById("jobs");
		expect([jobs.to, jobs.goKey, jobs.phase]).toEqual([
			"/jobs",
			"J",
			undefined,
		]);
		expect(routableNavItems()).toContain(jobs);
	});

	it("keeps the Jobs row lit on every tab and on a job", () => {
		expect(activeNavTo("/jobs")).toBe("/jobs");
		expect(activeNavTo("/jobs/runs")).toBe("/jobs");
		expect(activeNavTo("/jobs/schedulers")).toBe("/jobs");
		expect(activeNavTo("/jobs/runs/senly-payment-process/42")).toBe("/jobs");
	});
});
