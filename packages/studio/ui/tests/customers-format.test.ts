import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	customerInitials,
	customerName,
	formatDate,
	formatMoney,
	statusTone,
} from "../src/routes/customers/format";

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

describe("customerInitials", () => {
	it("takes one letter from each of the first two words", () => {
		expect(
			customerInitials(customer({ firstName: "Terry", lastName: "Njoroge" })),
		).toBe("TN");
	});

	it("takes two letters from a single word", () => {
		expect(customerInitials(customer({ firstName: "Irene" }))).toBe("IR");
	});

	it("reads an email's local part as words, digits and dots aside", () => {
		expect(
			customerInitials(customer({ email: "ruth.tumbo37@mailbox.test" })),
		).toBe("RT");
	});
});

describe("statusTone", () => {
	it("separates settled money from failed money", () => {
		expect(statusTone("SUCCEEDED")).toBe("positive");
		expect(statusTone("ACTIVE")).toBe("positive");
		expect(statusTone("PAID")).toBe("positive");
		expect(statusTone("FAILED")).toBe("negative");
		expect(statusTone("CANCELED")).toBe("negative");
		expect(statusTone("PAST_DUE")).toBe("negative");
	});

	it("leaves in-flight states quiet rather than colouring them", () => {
		expect(statusTone("OPEN")).toBe("neutral");
		expect(statusTone("REQUIRES_ACTION")).toBe("neutral");
	});

	it("reads a status whatever case it arrives in", () => {
		expect(statusTone("succeeded")).toBe("positive");
	});
});

describe("formatMoney", () => {
	it("scales integer minor units by the currency's own exponent", () => {
		// `Intl` separates a currency code from its amount with U+00A0.
		expect(formatMoney(987_500, "KES")).toBe("KES\u00A09,875.00");
		expect(formatMoney(1999, "usd")).toBe("$19.99");
		// JPY has no minor unit: dividing by 100 would misstate it 100-fold.
		expect(formatMoney(1999, "JPY")).toBe("¥1,999");
	});

	it("still scales an unformattable code instead of printing the integer", () => {
		// Not a three-letter code, so `Intl` refuses it outright.
		expect(formatMoney(1999, "US")).toBe("19.99 US");
	});
});

describe("formatDate", () => {
	it("keeps an unparseable value visible rather than showing Invalid Date", () => {
		expect(formatDate("not-a-date")).toBe("not-a-date");
		expect(formatDate(null)).toBe("—");
	});
});
