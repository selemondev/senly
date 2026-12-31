import { describe, expect, it } from "vitest";

import {
	BenefitFulfillmentStatus,
	CURRENCIES_2026_11_26,
	PaymentIntentStatus,
	Product,
	WebHookStatus,
	WebHookTrigger,
	WebhookEventShape,
} from "../src/index.js";

describe("serialized domain values", () => {
	it("preserves product and currency wire values", () => {
		expect(Object.values(Product)).toEqual(["good", "service"]);
		expect(CURRENCIES_2026_11_26).toEqual(["KES", "USD"]);
	});

	it("preserves webhook status, trigger, and event-shape values", () => {
		expect(Object.values(WebHookStatus)).toEqual([
			"PENDING",
			"PROCESSING",
			"SUCCEEDED",
			"FAILED",
			"RETRYING",
		]);
		expect(Object.values(WebHookTrigger)).toEqual([
			"SYSTEM",
			"MANUAL",
			"RETRY",
		]);
		expect(Object.values(WebhookEventShape)).toEqual(["snapshot", "thin"]);
	});

	it("keeps payment and benefit terminal states distinct", () => {
		expect(Object.values(PaymentIntentStatus)).toEqual([
			"REQUIRES_CONFIRMATION",
			"PROCESSING",
			"REQUIRES_ACTION",
			"SUCCEEDED",
			"FAILED",
			"CANCELED",
		]);
		expect(Object.values(BenefitFulfillmentStatus)).toEqual([
			"PENDING",
			"DELIVERED",
			"FAILED",
			"REVOCATION_REQUIRED",
		]);
	});
});
