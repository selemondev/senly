import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	formatDate,
	formatMoney,
	PAYMENT_INTENT_STATUS_TONES,
	SUBSCRIPTION_STATUS_TONES,
	toneOf,
	TRANSACTION_STATUS_TONES,
} from "../src/lib/domain-format";
import { customerName } from "../src/routes/customers/format";

const customer = (patch: Partial<CustomerSummary>): CustomerSummary => ({
	id: "cus_40010000-0027-4000-8000-0000000f4267",
	email: null,
	phoneNumber: null,
	firstName: null,
	lastName: null,
	externalId: null,
	createdAt: "2025-12-25T00:00:00.000Z",
	...patch,
});

describe("customerName", () => {
	it("prefers the name the customer gave", () => {
		expect(
			customerName(customer({ firstName: "Terry", lastName: "Njoroge" })),
		).toBe("Terry Njoroge");
		expect(customerName(customer({ firstName: "Irene" }))).toBe("Irene");
	});

	it("falls back to the email's local part when there is no name", () => {
		expect(customerName(customer({ email: "ruth.tumbo37@mailbox.test" }))).toBe(
			"ruth.tumbo37",
		);
	});

	it("falls back to the phone, then the id, so no row is nameless", () => {
		expect(customerName(customer({ phoneNumber: "+254715343819" }))).toBe(
			"+254715343819",
		);
		expect(customerName(customer({}))).toBe(
			"cus_40010000-0027-4000-8000-0000000f4267",
		);
	});
});

describe("status tones", () => {
	it("separates settled money from failed money", () => {
		expect(PAYMENT_INTENT_STATUS_TONES.SUCCEEDED).toBe("positive");
		expect(TRANSACTION_STATUS_TONES.COMPLETED).toBe("positive");
		expect(SUBSCRIPTION_STATUS_TONES.ACTIVE).toBe("positive");
		expect(PAYMENT_INTENT_STATUS_TONES.FAILED).toBe("negative");
		expect(TRANSACTION_STATUS_TONES.FAILED).toBe("negative");
	});

	it("tones in-flight states blue", () => {
		expect(TRANSACTION_STATUS_TONES.PENDING).toBe("info");
		expect(PAYMENT_INTENT_STATUS_TONES.PROCESSING).toBe("info");
		expect(SUBSCRIPTION_STATUS_TONES.TRIALING).toBe("info");
	});

	it("reads a status the contract types as text through the entity's map, neutral when unknown", () => {
		expect(toneOf(PAYMENT_INTENT_STATUS_TONES, "REQUIRES_ACTION")).toBe(
			"warning",
		);
		expect(toneOf(PAYMENT_INTENT_STATUS_TONES, "toString")).toBe("neutral");
		expect(toneOf(PAYMENT_INTENT_STATUS_TONES, "SOMETHING_NEW")).toBe(
			"neutral",
		);
	});
});

describe("formatMoney", () => {
	it("scales integer minor units by the currency's own exponent", () => {
		expect(formatMoney(987_500, "KES")).toBe("KES\u00A09,875.00");
		expect(formatMoney(1999, "usd")).toBe("$19.99");
		expect(formatMoney(1999, "JPY")).toBe("¥1,999");
	});

	it("still scales an unformattable code instead of printing the integer", () => {
		expect(formatMoney(1999, "US")).toBe("19.99 US");
	});
});

describe("formatDate", () => {
	it("keeps an unparseable value visible rather than showing Invalid Date", () => {
		expect(formatDate("not-a-date")).toBe("not-a-date");
		expect(formatDate(null)).toBe("—");
	});
});
