import { describe, expect, it } from "vitest";

import { createStudioRouter } from "../src/router";
import { activeNavTo, isUnmatched, pageTitle } from "../src/shell/nav";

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
		expect(pageTitle("/receipts")).toBe("Receipts · Senly Studio");
		expect(pageTitle("/receipts/0199a0a0-1b2c-7d3e-8f4a-5b6c7d8e9f00")).toBe(
			"0199…9f00 · Receipts · Senly Studio",
		);
		expect(pageTitle("/payment-methods")).toBe(
			"Payment methods · Senly Studio",
		);
		expect(
			pageTitle("/payment-methods/pm_40081b2c-9d3e-4f5a-8b6c-7d8e9f0a0045"),
		).toBe("pm_4008…0045 · Payment methods · Senly Studio");
	});

	it("takes the longest destination, so a nested one is not read as a record", () => {
		expect(pageTitle("/database/console")).toBe("SQL · Senly Studio");
		expect(pageTitle("/database/payment_methods")).toBe(
			"payment_methods · Tables · Senly Studio",
		);
		expect(pageTitle("/database/payment_receipts")).toBe(
			"payment_receipts · Tables · Senly Studio",
		);
		expect(pageTitle("/database/customers")).toBe(
			"customers · Tables · Senly Studio",
		);
		expect(pageTitle("/database/webhook_endpoint_deliveries")).toBe(
			"webhook_endpoint_deliveries · Tables · Senly Studio",
		);
	});

	it("falls back to the path's own section when an item only also owns it", () => {
		expect(pageTitle("/webhook-deliveries/whd_9c1d2e3f4a5b6c7d")).toBe(
			"whd_9c1d…6c7d · Webhook deliveries · Senly Studio",
		);
	});

	it("names the Usage tabs by their own pages", () => {
		expect(pageTitle("/meters")).toBe("Usage · Senly Studio");
		expect(pageTitle("/meters/mtr_400d0000-0000-4000-8000-000000c65d40")).toBe(
			"mtr_400d…5d40 · Usage · Senly Studio",
		);
		expect(pageTitle("/usage-events")).toBe("Usage events · Senly Studio");
	});

	it("names the Benefits tabs, and a grant under Grants", () => {
		expect(pageTitle("/benefits")).toBe("Benefits · Senly Studio");
		expect(
			pageTitle("/benefits/ben_40100000-0000-4000-8000-000000000001"),
		).toBe("ben_4010…0001 · Benefits · Senly Studio");
		expect(pageTitle("/benefit-grants")).toBe(
			"Grants · Benefits · Senly Studio",
		);
		expect(
			pageTitle("/benefit-grants/bgr_40110000-0000-4000-8000-000000000001"),
		).toBe("bgr_4011…0001 · Grants · Benefits · Senly Studio");
	});

	it("names the Jobs tabs, and a job by its id ahead of Runs", () => {
		expect(pageTitle("/jobs")).toBe("Jobs · Senly Studio");
		expect(pageTitle("/jobs/runs")).toBe("Runs · Jobs · Senly Studio");
		expect(pageTitle("/jobs/errors")).toBe("Errors · Jobs · Senly Studio");
		expect(pageTitle("/jobs/metrics")).toBe("Metrics · Jobs · Senly Studio");
		expect(pageTitle("/jobs/schedulers")).toBe(
			"Schedulers · Jobs · Senly Studio",
		);
		expect(pageTitle("/jobs/runs/senly-payment-process/42")).toBe(
			"42 · Runs · Jobs · Senly Studio",
		);
		expect(
			pageTitle(
				"/jobs/runs/senly-payment-process/repeat%3Apayment-status-poll%3A1760371200000",
			),
		).toBe("repe…0000 · Runs · Jobs · Senly Studio");
	});
});

describe("isUnmatched", () => {
	const router = createStudioRouter();

	it("passes a path a route renders, list or record", () => {
		expect(isUnmatched(router, "/customers")).toBe(false);
		expect(isUnmatched(router, "/customers/cus_1a2b")).toBe(false);
		expect(isUnmatched(router, "/database/customers")).toBe(false);
		expect(isUnmatched(router, "/receipts")).toBe(false);
		expect(
			isUnmatched(router, "/receipts/0199a0a0-1b2c-7d3e-8f4a-5b6c7d8e9f00"),
		).toBe(false);
		expect(isUnmatched(router, "/payment-methods")).toBe(false);
		expect(
			isUnmatched(
				router,
				"/payment-methods/pm_40081b2c-9d3e-4f5a-8b6c-7d8e9f0a0045",
			),
		).toBe(false);
	});

	it("passes every Jobs tab and a job page", () => {
		for (const path of [
			"/jobs",
			"/jobs/runs",
			"/jobs/errors",
			"/jobs/metrics",
			"/jobs/schedulers",
			"/jobs/runs/senly-payment-process/42",
		]) {
			expect(isUnmatched(router, path)).toBe(false);
		}
		expect(isUnmatched(router, "/jobs/runs/senly-payment-process")).toBe(true);
	});

	it("passes the Benefits and Grants lists and their records", () => {
		for (const path of [
			"/benefits",
			"/benefits/ben_40100000-0000-4000-8000-000000000001",
			"/benefit-grants",
			"/benefit-grants/bgr_40110000-0000-4000-8000-000000000001",
		]) {
			expect(isUnmatched(router, path)).toBe(false);
		}
		expect(isUnmatched(router, "/benefits/a/b")).toBe(true);
	});

	it("flags a path nothing matches, even under a real section", () => {
		expect(isUnmatched(router, "/nope-route")).toBe(true);
		expect(isUnmatched(router, "/customers/a/b")).toBe(true);
	});
});

describe("delivery pages in the rail", () => {
	it("light Webhooks on a delivery", () => {
		expect(activeNavTo("/webhook-deliveries/whd_0199a0a0")).toBe("/webhooks");
	});
});
