import { describe, expect, it } from "vitest";

import { pageTitle } from "../src/shell/nav";

describe("pageTitle", () => {
	it("names a list by its nav destination", () => {
		expect(pageTitle("/customers")).toBe("Customers · Senly Studio");
	});

	it("leads with the record a detail path points at", () => {
		expect(pageTitle("/customers/cus_1a2b")).toBe(
			"cus_1a2b · Customers · Senly Studio",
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
	});

	it("falls back to the path's own section when no nav item owns it", () => {
		expect(pageTitle("/webhook-deliveries/whd_9")).toBe(
			"whd_9 · Webhook deliveries · Senly Studio",
		);
	});
});
