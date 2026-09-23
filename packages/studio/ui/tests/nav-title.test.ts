import { describe, expect, it } from "vitest";

import { pageTitle } from "../src/shell/nav";

describe("pageTitle", () => {
	it("names a list by its nav destination", () => {
		expect(pageTitle("/customers")).toBe("Customers · Senly Studio");
	});

	it("leads with the record a detail path points at, shortened like the tables", () => {
		expect(pageTitle("/customers/cus_1a2b")).toBe(
			"cus_1a2b · Customers · Senly Studio",
		);
		expect(pageTitle("/events/evt_40081b2c-9d3e-4f5a-8b6c-7d8e9f0a0045")).toBe(
			"evt_4008…0045 · Events · Senly Studio",
		);
	});

	it("takes the longest destination, so a nested one is not read as a record", () => {
		expect(pageTitle("/database/console")).toBe("SQL · Senly Studio");
		expect(pageTitle("/database/payment_receipts")).toBe(
			"Receipts · Senly Studio",
		);
		expect(pageTitle("/database/customers")).toBe(
			"customers · Tables · Senly Studio",
		);
		expect(pageTitle("/database/webhook_endpoint_deliveries")).toBe(
			"webhook_endpoint_deliveries · Tables · Senly Studio",
		);
	});

	it("falls back to the path's own section when no nav item owns it", () => {
		expect(pageTitle("/webhook-deliveries/whd_9c1d2e3f4a5b6c7d")).toBe(
			"whd_9c1d…6c7d · Webhook deliveries · Senly Studio",
		);
	});
});
