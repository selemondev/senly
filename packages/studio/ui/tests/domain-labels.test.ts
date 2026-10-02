import { describe, expect, it } from "vitest";

import {
	deliveryStatusLabel,
	providerLabel,
	sentenceCase,
} from "../src/lib/domain-labels";

describe("sentenceCase", () => {
	it("turns an enum constant into a sentence-case label", () => {
		expect(sentenceCase("PAST_DUE")).toBe("Past due");
		expect(sentenceCase("requires_payment_method")).toBe(
			"Requires payment method",
		);
	});
});

describe("providerLabel", () => {
	it("names M-Pesa and falls back to sentence case for an unknown provider", () => {
		expect(providerLabel("DARAJA")).toBe("M-Pesa (Daraja)");
		expect(providerLabel("daraja")).toBe("M-Pesa (Daraja)");
		expect(providerLabel("CARD_GATEWAY")).toBe("Card gateway");
	});
});

describe("deliveryStatusLabel", () => {
	it("words PROCESSING as Sending and keeps an unknown status readable", () => {
		expect(deliveryStatusLabel("PROCESSING")).toBe("Sending");
		expect(deliveryStatusLabel("RETRYING")).toBe("Retrying");
		expect(deliveryStatusLabel("DEAD_LETTER")).toBe("Dead letter");
	});
});
