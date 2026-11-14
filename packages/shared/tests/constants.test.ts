import { describe, expect, it } from "vitest";

import {
	BenefitFulfillmentStatus,
	Currency,
	DEFAULT_PAYMENT_PROVIDER,
	PaymentIntentStatus,
	PaymentProviders,
	Product,
	Providers,
	WebHookStatus,
	WebHookTrigger,
	WebhookEventShape,
} from "../src/index.js";

describe("payment provider constants", () => {
	it("keeps the default provider and compatibility alias aligned", () => {
		expect(DEFAULT_PAYMENT_PROVIDER).toBe(PaymentProviders.DARAJA);
		expect(Providers).toBe(PaymentProviders);
		expect(PaymentProviders).toEqual({ DARAJA: "DARAJA" });
	});
});

describe("serialized domain values", () => {
	it("preserves product and currency wire values", () => {
		expect(Object.values(Product)).toEqual(["good", "service"]);
		expect(Object.values(Currency)).toEqual(["KES"]);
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
